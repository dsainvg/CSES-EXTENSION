import * as vscode from "vscode";
import { ConfigManager } from "./config/ConfigManager";
import { CsesFetcher } from "./cses/CsesFetcher";
import { ProblemWorkspaceManager } from "./fs/ProblemWorkspaceManager";
import { TestExecutionEngine } from "./test/TestExecutionEngine";
import { ProblemTreeProvider } from "./ui/ProblemTreeProvider";
import { CsesProblem } from "./types";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel("CSES Tester");
  const configManager = new ConfigManager();
  const fetcher = new CsesFetcher(context, outputChannel);
  const workspaceManager = new ProblemWorkspaceManager(fetcher, outputChannel);
  const testEngine = new TestExecutionEngine(configManager, outputChannel);
  const treeProvider = new ProblemTreeProvider(fetcher, outputChannel);
  const treeView = vscode.window.createTreeView("csesProblemView", {
    treeDataProvider: treeProvider,
    showCollapseAll: true
  });

  context.subscriptions.push(outputChannel, configManager, treeView);
  context.subscriptions.push(
    vscode.commands.registerCommand("csesTester.refreshProblems", async () => {
      await withErrorHandling("Refreshing CSES problems", async () => {
        await treeProvider.refresh(true);
      });
    }),
    vscode.commands.registerCommand("csesTester.searchProblems", async () => {
      await withErrorHandling("Searching CSES problems", async () => {
        const value = await vscode.window.showInputBox({
          title: "Search CSES Problems",
          prompt: "Search by problem ID or name",
          value: treeProvider.getFilterQuery()
        });
        if (value !== undefined) {
          treeProvider.setFilterQuery(value);
          treeView.description = value.trim() ? `Filter: ${value.trim()}` : "";
        }
      });
    }),
    vscode.commands.registerCommand("csesTester.clearProblemSearch", async () => {
      await withErrorHandling("Clearing problem search", async () => {
        treeProvider.setFilterQuery("");
        treeView.description = "";
      });
    }),
    vscode.commands.registerCommand("csesTester.clearCache", async () => {
      await withErrorHandling("Clearing CSES cache", async () => {
        await fetcher.clearProblemCache();
        await treeProvider.refresh(true);
      });
    }),
    vscode.commands.registerCommand("csesTester.selectProblem", async (problem: CsesProblem) => {
      await withErrorHandling(`Initializing ${problem.name}`, async () => {
        await workspaceManager.initializeProblem(problem, configManager.getConfig());
      });
    }),
    vscode.commands.registerCommand("csesTester.openProblem", async (problem: CsesProblem) => {
      await withErrorHandling(`Opening ${problem.name}`, async () => {
        await vscode.env.openExternal(vscode.Uri.parse(problem.taskUrl));
      });
    }),
    vscode.commands.registerCommand("csesTester.testCode", async () => {
      await withErrorHandling("Running tests", async () => {
        await testEngine.runForActiveEditor();
      });
    })
  );

  configManager.onDidChangeConfig((config) => {
    outputChannel.appendLine(`Configuration updated. Default language: ${config.defaultLanguage}`);
  });

  await withErrorHandling("Loading CSES problem list", async () => {
    await treeProvider.refresh(false);
  });
}

export function deactivate(): void {}

async function withErrorHandling(title: string, action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`${title} failed: ${message}`);
  }
}
