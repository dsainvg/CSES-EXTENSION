import AdmZip from "adm-zip";
import * as fs from "fs/promises";
import * as path from "path";
import * as vscode from "vscode";
import { CsesFetcher } from "../cses/CsesFetcher";
import { TesterConfig, CsesProblem, LanguageTemplate, SupportedLanguage } from "../types";

interface InitializedProblemResult {
  sourceFilePath: string;
  testsDirectory: string;
}

const FILE_TO_PROBLEM_MAP_KEY = "csesTester.fileToProblemId";

const templates: Record<SupportedLanguage, LanguageTemplate> = {
  C: {
    extension: "c",
    languageId: "c",
    content: (problemName, problemId) =>
      `/* ${problemName} */\n/* CSES ID: ${problemId} */\n#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n`
  },
  "C++": {
    extension: "cpp",
    languageId: "cpp",
    content: (problemName, problemId) =>
      `// ${problemName}\n// CSES ID: ${problemId}\n#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n\n    return 0;\n}\n`
  },
  Python: {
    extension: "py",
    languageId: "python",
    content: (problemName, problemId) =>
      `# ${problemName}\n# CSES ID: ${problemId}\n\ndef main() -> None:\n    pass\n\n\nif __name__ == "__main__":\n    main()\n`
  },
  JavaScript: {
    extension: "js",
    languageId: "javascript",
    content: (problemName, problemId) =>
      `// ${problemName}\n// CSES ID: ${problemId}\n"use strict";\n\nconst fs = require("fs");\nconst input = fs.readFileSync(0, "utf8").trim();\nvoid input;\n`
  },
  OCaml: {
    extension: "ml",
    languageId: "ocaml",
    content: (problemName, problemId) => `(* ${problemName} *)\n(* CSES ID: ${problemId} *)\nlet () = ()\n`
  }
};

export class ProblemWorkspaceManager {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly fetcher: CsesFetcher,
    private readonly outputChannel: vscode.OutputChannel
  ) {}

  public async initializeProblem(problem: CsesProblem, config: TesterConfig): Promise<InitializedProblemResult> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) {
      throw new Error("Open a workspace folder before initializing a CSES problem.");
    }

    const workspacePath = workspaceFolder.uri.fsPath;
    const safeName = this.getSafeName(problem.name);
    const languageTemplate = templates[config.defaultLanguage];
    const sourceFilePath = path.join(workspacePath, `${safeName}.${languageTemplate.extension}`);
    const sourceDir = path.dirname(sourceFilePath);
    const testsDirectory = path.join(sourceDir, ".tests", problem.id);

    await fs.mkdir(sourceDir, { recursive: true });

    const sourceExists = await this.pathExists(sourceFilePath);
    if (!sourceExists) {
      await fs.writeFile(sourceFilePath, languageTemplate.content(problem.name, problem.id), "utf8");
      this.outputChannel.appendLine(`Created starter file: ${sourceFilePath}`);
    } else {
      this.outputChannel.appendLine(`Starter file already exists: ${sourceFilePath}`);
    }

    await this.linkFileToProblemId(sourceFilePath, problem.id);
    const doc = await vscode.workspace.openTextDocument(sourceFilePath);
    await vscode.window.showTextDocument(doc, { preview: false });

    await fs.mkdir(testsDirectory, { recursive: true });
    const hasExistingTests = await this.hasCompleteTestPairs(testsDirectory);
    if (hasExistingTests) {
      this.outputChannel.appendLine(`Using existing tests in: ${testsDirectory}`);
    } else {
      try {
        const zipBuffers = await this.fetcher.downloadProblemTests(problem.id, config.sessionCookie);
        await fs.rm(testsDirectory, { recursive: true, force: true });
        await fs.mkdir(testsDirectory, { recursive: true });
        for (const zipBuffer of zipBuffers) {
          new AdmZip(zipBuffer).extractAllTo(testsDirectory, true);
        }
        this.outputChannel.appendLine(`Extracted ${zipBuffers.length} archive(s) to: ${testsDirectory}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.outputChannel.appendLine(`Test download skipped for ${problem.id}: ${message}`);
        void vscode.window.showWarningMessage(
          `Starter file created, but tests were not downloaded for ${problem.id}.`
        );
      }
    }

    return {
      sourceFilePath,
      testsDirectory
    };
  }

  private getSafeName(name: string): string {
    return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/\s+/g, "_").trim() || "CSES_Problem";
  }

  private async pathExists(targetPath: string): Promise<boolean> {
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  private async linkFileToProblemId(sourceFilePath: string, problemId: string): Promise<void> {
    const map = this.context.workspaceState.get<Record<string, string>>(FILE_TO_PROBLEM_MAP_KEY, {});
    map[this.normalizePath(sourceFilePath)] = problemId;
    await this.context.workspaceState.update(FILE_TO_PROBLEM_MAP_KEY, map);
  }

  private normalizePath(value: string): string {
    return process.platform === "win32" ? value.toLowerCase() : value;
  }

  private async hasCompleteTestPairs(testsDirectory: string): Promise<boolean> {
    try {
      const entries = await fs.readdir(testsDirectory, { withFileTypes: true });
      const names = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
      for (const name of names) {
        if (!name.endsWith(".in")) {
          continue;
        }
        const base = name.slice(0, -3);
        if (names.has(`${base}.out`)) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }
}
