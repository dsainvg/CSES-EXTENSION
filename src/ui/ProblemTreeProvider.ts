import * as vscode from "vscode";
import { CsesFetcher } from "../cses/CsesFetcher";
import { CsesProblem } from "../types";

class CategoryItem extends vscode.TreeItem {
  constructor(public readonly category: string) {
    super(category, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = "categoryItem";
  }
}

class ProblemItem extends vscode.TreeItem {
  constructor(public readonly problem: CsesProblem) {
    super(problem.name, vscode.TreeItemCollapsibleState.None);
    this.description = `#${problem.id}`;
    this.contextValue = "problemItem";
    this.command = {
      command: "csesTester.selectProblem",
      title: "Initialize CSES Problem",
      arguments: [problem]
    };
    this.tooltip = `${problem.name}\n${problem.taskUrl}`;
  }
}

export class ProblemTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  private problems: CsesProblem[] = [];
  private loading = false;
  private filterQuery = "";

  public readonly onDidChangeTreeData = this.changeEmitter.event;

  constructor(private readonly fetcher: CsesFetcher, private readonly outputChannel: vscode.OutputChannel) {}

  public async refresh(forceRefresh = false): Promise<void> {
    this.loading = true;
    this.changeEmitter.fire();
    try {
      this.problems = await this.fetcher.getProblemList(forceRefresh);
    } catch (error) {
      this.problems = [];
      const message = error instanceof Error ? error.message : String(error);
      this.outputChannel.appendLine(`Unable to fetch CSES problem list: ${message}`);
      throw error;
    } finally {
      this.loading = false;
      this.changeEmitter.fire();
    }
  }

  public setFilterQuery(query: string): void {
    this.filterQuery = query.trim();
    this.changeEmitter.fire();
  }

  public getFilterQuery(): string {
    return this.filterQuery;
  }

  public getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  public getChildren(element?: vscode.TreeItem): vscode.ProviderResult<vscode.TreeItem[]> {
    if (this.loading) {
      return [new vscode.TreeItem("Loading CSES problems...", vscode.TreeItemCollapsibleState.None)];
    }

    const filteredProblems = this.getFilteredProblems();
    if (!element) {
      if (filteredProblems.length === 0) {
        return [new vscode.TreeItem("No problems match the current search.", vscode.TreeItemCollapsibleState.None)];
      }
      const categories = [...new Set(filteredProblems.map((problem) => problem.category))];
      return categories.map((category) => new CategoryItem(category));
    }

    if (element instanceof CategoryItem) {
      return filteredProblems
        .filter((problem) => problem.category === element.category)
        .map((problem) => new ProblemItem(problem));
    }

    return [];
  }

  private getFilteredProblems(): CsesProblem[] {
    const query = this.filterQuery.toLowerCase();
    if (!query) {
      return this.problems;
    }
    return this.problems.filter((problem) => {
      const byId = problem.id.toLowerCase().includes(query);
      const byName = problem.name.toLowerCase().includes(query);
      return byId || byName;
    });
  }
}
