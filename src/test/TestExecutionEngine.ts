import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { spawn } from "child_process";
import * as vscode from "vscode";
import { ConfigManager } from "../config/ConfigManager";
import { ActiveTestContext, TestCaseResult, TestRunSummary } from "../types";

type RuntimeSpec = {
  command: string;
  args: string[];
  cleanupPath?: string;
};

type TestProcessResult = {
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
};

export class TestExecutionEngine {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly configManager: ConfigManager,
    private readonly outputChannel: vscode.OutputChannel
  ) {}

  public async runForActiveEditor(options?: { onlyCaseNames?: string[] }): Promise<TestRunSummary> {
    const context = await this.getActiveTestContext();
    const sourceFile = context.sourceFile;
    const ext = path.extname(sourceFile).toLowerCase();
    const testsDir = context.testsDirectory;

    await this.ensureTestsDirectory(testsDir);
    const config = this.configManager.getConfig();
    const timeoutMs = Math.max(100, config.testTimeoutMs);
    const runtime = await this.prepareRuntime(ext, sourceFile);

    try {
      const allTestCases = await this.collectTestCases(testsDir);
      if (allTestCases.length === 0) {
        throw new Error(`No .in/.out test pairs found in ${testsDir}.`);
      }
      const testCases =
        options?.onlyCaseNames && options.onlyCaseNames.length > 0
          ? allTestCases.filter((testCase) => options.onlyCaseNames?.includes(testCase.name))
          : allTestCases;
      if (testCases.length === 0) {
        throw new Error("No matching test cases found to run.");
      }

      const results: TestCaseResult[] = [];
      for (const testCase of testCases) {
        const input = await fs.readFile(testCase.inputPath, "utf8");
        const expected = await fs.readFile(testCase.outputPath, "utf8");
        const processResult = await this.runTestProcess(runtime.command, runtime.args, input, path.dirname(sourceFile), timeoutMs);
        const actualNormalized = this.normalizeOutput(processResult.stdout);
        const expectedNormalized = this.normalizeOutput(expected);
        const passed = !processResult.timedOut && actualNormalized === expectedNormalized;

        results.push({
          name: testCase.name,
          passed,
          timedOut: processResult.timedOut,
          executionTimeMs: processResult.durationMs,
          expected: expectedNormalized,
          actual: actualNormalized,
          stderr: processResult.stderr.trim()
        });
      }

      const summary = this.renderResults(results, sourceFile, context.problemId, testsDir);
      return summary;
    } finally {
      if (runtime.cleanupPath) {
        await fs.rm(runtime.cleanupPath, { force: true });
      }
    }
  }

  public async getActiveTestContext(): Promise<ActiveTestContext> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      throw new Error("Open a source file before running tests.");
    }
    const sourceFile = editor.document.uri.fsPath;
    const problemId = this.resolveProblemId(sourceFile, editor.document.getText());
    if (!problemId) {
      throw new Error("Could not determine CSES problem ID for this file. Initialize it from the Problem Set view first.");
    }
    return {
      sourceFile,
      problemId,
      testsDirectory: path.join(path.dirname(sourceFile), ".tests", problemId)
    };
  }

  public async addCustomTestCaseToActiveEditor(
    name: string,
    input: string,
    expected: string
  ): Promise<{ caseName: string; inputPath: string; outputPath: string; testsDirectory: string }> {
    const context = await this.getActiveTestContext();
    await fs.mkdir(context.testsDirectory, { recursive: true });
    const normalizedBaseName = this.getCustomCaseBaseName(name);
    const baseName =
      normalizedBaseName.length > 0
        ? await this.allocateUniqueCaseName(context.testsDirectory, normalizedBaseName)
        : await this.getNextNumericCaseName(context.testsDirectory);
    const inputPath = path.join(context.testsDirectory, `${baseName}.in`);
    const outputPath = path.join(context.testsDirectory, `${baseName}.out`);
    await fs.writeFile(inputPath, input, "utf8");
    await fs.writeFile(outputPath, expected, "utf8");
    return { caseName: baseName, inputPath, outputPath, testsDirectory: context.testsDirectory };
  }

  public async getNextAutoCaseNameForActiveEditor(): Promise<string> {
    const context = await this.getActiveTestContext();
    await fs.mkdir(context.testsDirectory, { recursive: true });
    return this.getNextNumericCaseName(context.testsDirectory);
  }

  private async ensureTestsDirectory(testsDir: string): Promise<void> {
    try {
      const stats = await fs.stat(testsDir);
      if (!stats.isDirectory()) {
        throw new Error(`${testsDir} is not a directory.`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Test directory not found: ${testsDir}. Initialize the problem first. (${message})`);
    }
  }

  private async collectTestCases(testsDir: string): Promise<Array<{ name: string; inputPath: string; outputPath: string }>> {
    const entries = await fs.readdir(testsDir, { withFileTypes: true });
    const inFiles = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".in"))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    return inFiles
      .map((inFile) => {
        const base = inFile.slice(0, -3);
        const outFile = `${base}.out`;
        const outputExists = entries.some((entry) => entry.isFile() && entry.name === outFile);
        if (!outputExists) {
          return null;
        }
        return {
          name: base,
          inputPath: path.join(testsDir, inFile),
          outputPath: path.join(testsDir, outFile)
        };
      })
      .filter((entry): entry is { name: string; inputPath: string; outputPath: string } => entry !== null);
  }

  private async prepareRuntime(ext: string, sourceFile: string): Promise<RuntimeSpec> {
    const config = this.configManager.getConfig();
    const sourceDir = path.dirname(sourceFile);

    if (ext === ".c" || ext === ".cpp" || ext === ".cc" || ext === ".cxx") {
      const executable = path.join(
        os.tmpdir(),
        `cses_${path.basename(sourceFile, ext)}_${Date.now()}${process.platform === "win32" ? ".exe" : ""}`
      );
      const args = [...this.tokenizeArgs(config.cppFlags), sourceFile, "-o", executable];
      await this.runCompiler(config.cppCompiler, args, sourceDir);
      return { command: executable, args: [], cleanupPath: executable };
    }

    if (ext === ".py") {
      const pythonCommand =
        process.platform === "win32" && config.pythonCommand.trim().toLowerCase() === "python3"
          ? "python"
          : config.pythonCommand;
      return { command: pythonCommand, args: [sourceFile] };
    }

    if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
      return { command: config.nodeCommand, args: [sourceFile] };
    }

    if (ext === ".ml") {
      const executable = path.join(
        os.tmpdir(),
        `cses_${path.basename(sourceFile, ext)}_${Date.now()}${process.platform === "win32" ? ".exe" : ""}`
      );
      await this.runCompiler(config.ocamlCompiler, [sourceFile, "-o", executable], sourceDir);
      return { command: executable, args: [], cleanupPath: executable };
    }

    throw new Error(`Unsupported file extension: ${ext}`);
  }

  private async runCompiler(command: string, args: string[], cwd: string): Promise<void> {
    const { stdout, stderr, code } = await this.runCommand(command, args, cwd);
    if (code !== 0) {
      throw new Error(
        `Compilation failed with code ${code}.\n` +
          (stdout ? `stdout:\n${stdout}\n` : "") +
          (stderr ? `stderr:\n${stderr}` : "")
      );
    }
  }

  private runCommand(
    command: string,
    args: string[],
    cwd: string
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd });
      let stdout = "";
      let stderr = "";

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      child.on("error", (error) => {
        reject(new Error(`Failed to start command "${command}": ${error.message}`));
      });

      child.on("close", (code) => {
        resolve({ code, stdout, stderr });
      });
    });
  }

  private runTestProcess(
    command: string,
    args: string[],
    input: string,
    cwd: string,
    timeoutMs: number
  ): Promise<TestProcessResult> {
    return new Promise((resolve, reject) => {
      const startedAt = process.hrtime.bigint();
      const child = spawn(command, args, { cwd });
      let stdout = "";
      let stderr = "";
      let timedOut = false;

      const timeoutHandle = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });

      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });

      child.on("error", (error) => {
        clearTimeout(timeoutHandle);
        reject(new Error(`Failed to run "${command}": ${error.message}`));
      });

      child.on("close", () => {
        clearTimeout(timeoutHandle);
        const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
        resolve({ stdout, stderr, timedOut, durationMs });
      });

      child.stdin.write(input);
      child.stdin.end();
    });
  }

  private renderResults(
    results: TestCaseResult[],
    sourceFile: string,
    problemId: string,
    testsDirectory: string
  ): TestRunSummary {
    const total = results.length;
    const passed = results.filter((result) => result.passed).length;
    const failed = total - passed;
    const totalMs = results.reduce((sum, result) => sum + result.executionTimeMs, 0);
    const avgMs = total > 0 ? results.reduce((sum, result) => sum + result.executionTimeMs, 0) / total : 0;

    this.outputChannel.clear();
    this.outputChannel.appendLine(`CSES Tester: ${path.basename(sourceFile)}`);
    this.outputChannel.appendLine(
      `Summary: ${passed}/${total} passed, ${failed} failed. Total ${totalMs.toFixed(2)} ms, Avg ${avgMs.toFixed(2)} ms`
    );
    this.outputChannel.appendLine("");

    for (const result of results) {
      const status = result.passed ? "PASS" : result.timedOut ? "TIMEOUT" : "FAIL";
      this.outputChannel.appendLine(`[${status}] ${result.name} (${result.executionTimeMs.toFixed(2)} ms)`);
      if (!result.passed) {
        this.outputChannel.appendLine("Expected:");
        this.outputChannel.appendLine(result.expected || "<empty>");
        this.outputChannel.appendLine("Actual:");
        this.outputChannel.appendLine(result.actual || "<empty>");
        if (result.stderr) {
          this.outputChannel.appendLine("stderr:");
          this.outputChannel.appendLine(result.stderr);
        }
      }
      this.outputChannel.appendLine("");
    }

    this.outputChannel.show(true);

    return {
      sourceFile,
      problemId,
      testsDirectory,
      results,
      passed,
      failed,
      totalTimeMs: totalMs,
      averageTimeMs: avgMs
    };
  }

  private normalizeOutput(value: string): string {
    return value
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t]+$/g, ""))
      .join("\n")
      .trimEnd();
  }

  private tokenizeArgs(flags: string): string[] {
    const tokens = flags.match(/"([^"]*)"|'([^']*)'|[^\s]+/g);
    if (!tokens) {
      return [];
    }
    return tokens.map((token) => token.replace(/^['"]|['"]$/g, ""));
  }

  private resolveProblemId(sourceFile: string, fileContent: string): string | undefined {
    const map = this.context.workspaceState.get<Record<string, string>>("csesTester.fileToProblemId", {});
    const mapped = map[this.normalizePath(sourceFile)];
    if (mapped) {
      return mapped;
    }

    const markerMatch = fileContent.match(/CSES ID:\s*(\d+)/i);
    return markerMatch?.[1];
  }

  private normalizePath(value: string): string {
    return process.platform === "win32" ? value.toLowerCase() : value;
  }

  private getCustomCaseBaseName(value: string): string {
    return value.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/\s+/g, "_");
  }

  private async allocateUniqueCaseName(testsDir: string, preferredName: string): Promise<string> {
    const entries = await fs.readdir(testsDir);
    if (!entries.includes(`${preferredName}.in`) && !entries.includes(`${preferredName}.out`)) {
      return preferredName;
    }
    let suffix = 1;
    while (entries.includes(`${preferredName}_${suffix}.in`) || entries.includes(`${preferredName}_${suffix}.out`)) {
      suffix += 1;
    }
    return `${preferredName}_${suffix}`;
  }

  private async getNextNumericCaseName(testsDir: string): Promise<string> {
    const entries = await fs.readdir(testsDir);
    let maxValue = 0;
    for (const entry of entries) {
      if (!entry.endsWith(".in") && !entry.endsWith(".out")) {
        continue;
      }
      const baseName = entry.replace(/\.(in|out)$/i, "");
      if (!/^\d+$/.test(baseName)) {
        continue;
      }
      const numeric = Number(baseName);
      if (Number.isFinite(numeric) && numeric > maxValue) {
        maxValue = numeric;
      }
    }
    return String(maxValue + 1);
  }
}
