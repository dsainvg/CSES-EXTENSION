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

const templates: Record<SupportedLanguage, LanguageTemplate> = {
  C: {
    extension: "c",
    languageId: "c",
    content: (problemName) => `/* ${problemName} */\n#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n`
  },
  "C++": {
    extension: "cpp",
    languageId: "cpp",
    content: (problemName) =>
      `// ${problemName}\n#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n\n    return 0;\n}\n`
  },
  Python: {
    extension: "py",
    languageId: "python",
    content: (problemName) => `# ${problemName}\n\ndef main() -> None:\n    pass\n\n\nif __name__ == "__main__":\n    main()\n`
  },
  JavaScript: {
    extension: "js",
    languageId: "javascript",
    content: (problemName) =>
      `// ${problemName}\n"use strict";\n\nconst fs = require("fs");\nconst input = fs.readFileSync(0, "utf8").trim();\nvoid input;\n`
  },
  OCaml: {
    extension: "ml",
    languageId: "ocaml",
    content: (problemName) => `(* ${problemName} *)\nlet () = ()\n`
  }
};

export class ProblemWorkspaceManager {
  constructor(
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
    const testsDirectory = path.join(sourceDir, ".cses_tests", safeName);

    await fs.mkdir(sourceDir, { recursive: true });

    const sourceExists = await this.pathExists(sourceFilePath);
    if (!sourceExists) {
      await fs.writeFile(sourceFilePath, languageTemplate.content(problem.name), "utf8");
      this.outputChannel.appendLine(`Created starter file: ${sourceFilePath}`);
    } else {
      this.outputChannel.appendLine(`Starter file already exists: ${sourceFilePath}`);
    }

    const zipBuffer = await this.fetcher.downloadProblemTests(problem.id, config.sessionCookie);
    await fs.rm(testsDirectory, { recursive: true, force: true });
    await fs.mkdir(testsDirectory, { recursive: true });
    new AdmZip(zipBuffer).extractAllTo(testsDirectory, true);
    this.outputChannel.appendLine(`Extracted tests to: ${testsDirectory}`);

    const doc = await vscode.workspace.openTextDocument(sourceFilePath);
    await vscode.window.showTextDocument(doc, { preview: false });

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
}
