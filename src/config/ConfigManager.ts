import * as vscode from "vscode";
import { TesterConfig } from "../types";

export class ConfigManager implements vscode.Disposable {
  private currentConfig: TesterConfig;
  private readonly changeEmitter = new vscode.EventEmitter<TesterConfig>();
  private readonly disposables: vscode.Disposable[] = [];

  public readonly onDidChangeConfig = this.changeEmitter.event;

  constructor() {
    this.currentConfig = this.readConfig();
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("csesTester")) {
          this.currentConfig = this.readConfig();
          this.changeEmitter.fire(this.currentConfig);
        }
      })
    );
  }

  public getConfig(): TesterConfig {
    return this.currentConfig;
  }

  public dispose(): void {
    this.changeEmitter.dispose();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  private readConfig(): TesterConfig {
    const config = vscode.workspace.getConfiguration("csesTester");
    return {
      defaultLanguage: config.get<TesterConfig["defaultLanguage"]>("defaultLanguage", "C++"),
      cppCompiler: config.get<string>("cppCompiler", "g++"),
      cppFlags: config.get<string>("cppFlags", "-O2 -Wall -std=c++17"),
      pythonCommand: config.get<string>("pythonCommand", "python3"),
      nodeCommand: config.get<string>("nodeCommand", "node"),
      ocamlCompiler: config.get<string>("ocamlCompiler", "ocamlopt"),
      openProblemInBrowserOnSelect: config.get<boolean>("openProblemInBrowserOnSelect", false),
      sessionCookie: config.get<string>("sessionCookie", ""),
      testTimeoutMs: config.get<number>("testTimeoutMs", 3000),
      problemListCacheTtlHours: config.get<number>("problemListCacheTtlHours", 6)
    };
  }
}
