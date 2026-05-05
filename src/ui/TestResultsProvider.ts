import * as fs from "fs/promises";
import * as path from "path";
import * as vscode from "vscode";
import { ActiveTestContext, TestCaseResult, TestRunSummary } from "../types";

type TreeNode = ContextItem | ProgressItem | CaseItem | DetailItem;

interface CaseFiles {
  name: string;
  inputPath?: string;
  outputPath?: string;
}

class ContextItem extends vscode.TreeItem {
  constructor(context: ActiveTestContext) {
    super(`Problem ${context.problemId}`, vscode.TreeItemCollapsibleState.None);
    this.description = path.basename(context.sourceFile);
    this.tooltip = `Source: ${context.sourceFile}\nTests: ${context.testsDirectory}`;
    this.iconPath = new vscode.ThemeIcon("symbol-number");
  }
}

class ProgressItem extends vscode.TreeItem {
  constructor(summary: TestRunSummary | undefined, totalCases: number) {
    if (!summary) {
      super("Progress: not run yet", vscode.TreeItemCollapsibleState.None);
      this.description = `${totalCases} test case(s)`;
      this.iconPath = new vscode.ThemeIcon("history");
      return;
    }

    const total = summary.results.length;
    const percent = total === 0 ? 0 : Math.round((summary.passed / total) * 100);
    super(`Progress: ${summary.passed}/${total} (${percent}%)`, vscode.TreeItemCollapsibleState.None);
    this.description = `Failed: ${summary.failed} | Total: ${summary.totalTimeMs.toFixed(2)} ms`;
    this.iconPath = new vscode.ThemeIcon(
      summary.failed === 0 ? "pass-filled" : "warning",
      new vscode.ThemeColor(summary.failed === 0 ? "terminal.ansiGreen" : "terminal.ansiRed")
    );
  }
}

class CaseItem extends vscode.TreeItem {
  constructor(
    public readonly caseFiles: CaseFiles,
    public readonly result: TestCaseResult | undefined
  ) {
    const hasBothFiles = Boolean(caseFiles.inputPath && caseFiles.outputPath);
    const isFailed = result ? !result.passed : false;
    super(caseFiles.name, isFailed || !hasBothFiles ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    this.contextValue = "testCaseItem";

    if (!hasBothFiles) {
      this.description = "Incomplete (.in/.out missing)";
      this.iconPath = new vscode.ThemeIcon("warning", new vscode.ThemeColor("terminal.ansiYellow"));
      return;
    }

    if (!result) {
      this.description = "Not run";
      this.iconPath = new vscode.ThemeIcon("circle-large-outline", new vscode.ThemeColor("descriptionForeground"));
      return;
    }

    const status = result.passed ? "PASS" : result.timedOut ? "TIMEOUT" : "FAIL";
    this.description = `${status} | ${result.executionTimeMs.toFixed(2)} ms`;
    this.iconPath = new vscode.ThemeIcon(
      result.passed ? "pass" : "error",
      new vscode.ThemeColor(result.passed ? "terminal.ansiGreen" : "terminal.ansiRed")
    );
  }
}

class DetailItem extends vscode.TreeItem {
  constructor(label: string, value: string, icon: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = value.length > 60 ? `${value.slice(0, 57)}...` : value;
    this.tooltip = value || "<empty>";
    this.iconPath = new vscode.ThemeIcon(icon);
  }
}

export class TestResultsProvider implements vscode.TreeDataProvider<TreeNode> {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private activeContext: ActiveTestContext | undefined;
  private latestSummary: TestRunSummary | undefined;
  private cases: CaseFiles[] = [];

  public readonly onDidChangeTreeData = this.changeEmitter.event;

  public async setActiveProblem(context: ActiveTestContext): Promise<void> {
    this.activeContext = context;
    if (this.latestSummary && this.latestSummary.problemId !== context.problemId) {
      this.latestSummary = undefined;
    }
    await this.reloadCases();
    this.changeEmitter.fire();
  }

  public setSummary(summary: TestRunSummary): void {
    this.activeContext = {
      sourceFile: summary.sourceFile,
      problemId: summary.problemId,
      testsDirectory: summary.testsDirectory
    };
    this.latestSummary = summary;
    this.changeEmitter.fire();
  }

  public getFailedCaseNames(): string[] {
    if (!this.latestSummary || !this.activeContext) {
      return [];
    }
    if (this.latestSummary.problemId !== this.activeContext.problemId) {
      return [];
    }
    return this.latestSummary.results.filter((result) => !result.passed).map((result) => result.name);
  }

  public async refreshActive(): Promise<void> {
    await this.reloadCases();
    this.changeEmitter.fire();
  }

  public clear(): void {
    this.activeContext = undefined;
    this.latestSummary = undefined;
    this.cases = [];
    this.changeEmitter.fire();
  }

  public getTreeItem(element: TreeNode): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: TreeNode): vscode.ProviderResult<TreeNode[]> {
    if (!this.activeContext) {
      return [new vscode.TreeItem("Select a problem to load tests.", vscode.TreeItemCollapsibleState.None)];
    }

    if (!element) {
      const summaryForActive =
        this.latestSummary && this.latestSummary.problemId === this.activeContext.problemId ? this.latestSummary : undefined;
      const nodes: TreeNode[] = [
        new ContextItem(this.activeContext),
        new ProgressItem(summaryForActive, this.cases.length)
      ];
      if (this.cases.length === 0) {
        nodes.push(new DetailItem("Tests", "No .in/.out files found in this directory yet.", "info"));
      } else {
        nodes.push(...this.cases.map((caseFiles) => new CaseItem(caseFiles, this.findResult(caseFiles.name))));
      }
      return nodes;
    }

    if (element instanceof CaseItem) {
      const details: DetailItem[] = [];
      details.push(new DetailItem("Input file", element.caseFiles.inputPath ?? "<missing>", "file"));
      details.push(new DetailItem("Output file", element.caseFiles.outputPath ?? "<missing>", "file"));

      if (element.result && !element.result.passed) {
        details.push(new DetailItem("Expected", element.result.expected || "<empty>", "symbol-string"));
        details.push(new DetailItem("Actual", element.result.actual || "<empty>", "symbol-string"));
        details.push(new DetailItem("stderr", element.result.stderr || "<empty>", "terminal"));
      }
      return details;
    }

    return [];
  }

  private async reloadCases(): Promise<void> {
    if (!this.activeContext) {
      this.cases = [];
      return;
    }

    try {
      const entries = await fs.readdir(this.activeContext.testsDirectory, { withFileTypes: true });
      const byName = new Map<string, CaseFiles>();

      for (const entry of entries) {
        if (!entry.isFile()) {
          continue;
        }
        if (!entry.name.endsWith(".in") && !entry.name.endsWith(".out")) {
          continue;
        }
        const isInput = entry.name.endsWith(".in");
        const baseName = entry.name.replace(/\.(in|out)$/i, "");
        const current = byName.get(baseName) ?? { name: baseName };
        if (isInput) {
          current.inputPath = path.join(this.activeContext.testsDirectory, entry.name);
        } else {
          current.outputPath = path.join(this.activeContext.testsDirectory, entry.name);
        }
        byName.set(baseName, current);
      }

      this.cases = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    } catch {
      this.cases = [];
    }
  }

  private findResult(caseName: string): TestCaseResult | undefined {
    if (!this.latestSummary || !this.activeContext) {
      return undefined;
    }
    if (this.latestSummary.problemId !== this.activeContext.problemId) {
      return undefined;
    }
    return this.latestSummary.results.find((result) => result.name === caseName);
  }
}
