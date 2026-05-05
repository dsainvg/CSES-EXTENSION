import * as vscode from "vscode";
import { ConfigManager } from "./config/ConfigManager";
import { CsesFetcher } from "./cses/CsesFetcher";
import { ProblemWorkspaceManager } from "./fs/ProblemWorkspaceManager";
import { TestExecutionEngine } from "./test/TestExecutionEngine";
import { ProblemTreeProvider } from "./ui/ProblemTreeProvider";
import { TestResultsProvider } from "./ui/TestResultsProvider";
import { CsesProblem } from "./types";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const outputChannel = vscode.window.createOutputChannel("CSES Tester");
  const configManager = new ConfigManager();
  const fetcher = new CsesFetcher(context, outputChannel);
  const workspaceManager = new ProblemWorkspaceManager(context, fetcher, outputChannel);
  const testEngine = new TestExecutionEngine(context, configManager, outputChannel);
  const treeProvider = new ProblemTreeProvider(fetcher, outputChannel);
  const testResultsProvider = new TestResultsProvider();
  const treeView = vscode.window.createTreeView("csesProblemView", { treeDataProvider: treeProvider, showCollapseAll: true });

  context.subscriptions.push(outputChannel, configManager, treeView);
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider("csesTestingView", testResultsProvider),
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
        const config = configManager.getConfig();
        const initialized = await workspaceManager.initializeProblem(problem, config);
        await testResultsProvider.setActiveProblem({
          sourceFile: initialized.sourceFilePath,
          problemId: problem.id,
          testsDirectory: initialized.testsDirectory
        });
        if (config.openProblemInBrowserOnSelect) {
          await vscode.env.openExternal(vscode.Uri.parse(problem.taskUrl));
        }
        await vscode.commands.executeCommand("workbench.view.extension.csesTester");
      });
    }),
    vscode.commands.registerCommand("csesTester.openProblem", async (problem: CsesProblem) => {
      await withErrorHandling(`Opening ${problem.name}`, async () => {
        await vscode.env.openExternal(vscode.Uri.parse(problem.taskUrl));
      });
    }),
    vscode.commands.registerCommand("csesTester.testCode", async () => {
      await withErrorHandling("Running tests", async () => {
        await vscode.commands.executeCommand("workbench.view.extension.csesTester");
        const summary = await testEngine.runForActiveEditor();
        await testResultsProvider.setActiveProblem({
          sourceFile: summary.sourceFile,
          problemId: summary.problemId,
          testsDirectory: summary.testsDirectory
        });
        testResultsProvider.setSummary(summary);
      });
    }),
    vscode.commands.registerCommand("csesTester.runFailedTests", async () => {
      await withErrorHandling("Running failed tests", async () => {
        await vscode.commands.executeCommand("workbench.view.extension.csesTester");
        const failedCases = testResultsProvider.getFailedCaseNames();
        if (failedCases.length === 0) {
          vscode.window.showInformationMessage("No failed tests to rerun.");
          return;
        }
        const summary = await testEngine.runForActiveEditor({ onlyCaseNames: failedCases });
        await testResultsProvider.setActiveProblem({
          sourceFile: summary.sourceFile,
          problemId: summary.problemId,
          testsDirectory: summary.testsDirectory
        });
        testResultsProvider.setSummary(summary);
      });
    }),
    vscode.commands.registerCommand("csesTester.runSingleTestCase", async (item?: { caseFiles?: { name?: string } }) => {
      await withErrorHandling("Running selected test case", async () => {
        const caseName = item?.caseFiles?.name;
        if (!caseName) {
          throw new Error("No test case selected.");
        }
        await vscode.commands.executeCommand("workbench.view.extension.csesTester");
        const summary = await testEngine.runForActiveEditor({ onlyCaseNames: [caseName] });
        await testResultsProvider.setActiveProblem({
          sourceFile: summary.sourceFile,
          problemId: summary.problemId,
          testsDirectory: summary.testsDirectory
        });
        testResultsProvider.setSummary(summary);
      });
    }),
    vscode.commands.registerCommand("csesTester.addCustomTestCase", async () => {
      await withErrorHandling("Adding custom test", async () => {
        await vscode.commands.executeCommand("workbench.view.extension.csesTester");

        const caseName = await vscode.window.showInputBox({
          title: "Add Custom Test Case",
          prompt: "Test case name",
          value: "custom_case"
        });
        if (caseName === undefined) {
          return;
        }

        const inputRaw = await vscode.window.showInputBox({
          title: "Add Custom Test Case",
          prompt: "Input content (use \\n for line breaks)",
          value: ""
        });
        if (inputRaw === undefined) {
          return;
        }

        const expectedRaw = await vscode.window.showInputBox({
          title: "Add Custom Test Case",
          prompt: "Expected output (use \\n for line breaks)",
          value: ""
        });
        if (expectedRaw === undefined) {
          return;
        }

        const decodeEscapes = (value: string): string => value.replace(/\\n/g, "\n").replace(/\\t/g, "\t");
        const savedCase = await testEngine.addCustomTestCaseToActiveEditor(
          caseName,
          decodeEscapes(inputRaw),
          decodeEscapes(expectedRaw)
        );
        const activeContext = await testEngine.getActiveTestContext();
        await testResultsProvider.setActiveProblem(activeContext);
        vscode.window.showInformationMessage(
          `Custom test saved as ${savedCase.caseName}.in and ${savedCase.caseName}.out in ${savedCase.testsDirectory}`
        );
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
