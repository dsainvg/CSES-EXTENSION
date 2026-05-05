import axios from "axios";
import * as cheerio from "cheerio";
import * as vscode from "vscode";
import { CsesProblem } from "../types";

export class ProblemPreviewPanel {
  private panel: vscode.WebviewPanel | undefined;

  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  public async show(problem: CsesProblem): Promise<void> {
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(
        "csesProblemPreview",
        `CSES: ${problem.name}`,
        {
          viewColumn: vscode.ViewColumn.Beside,
          preserveFocus: true
        },
        {
          enableFindWidget: true
        }
      );
      this.panel.onDidDispose(() => {
        this.panel = undefined;
      });
    }

    this.panel.title = `CSES: ${problem.name}`;
    this.panel.webview.html = await this.buildHtml(problem);
    this.panel.reveal(vscode.ViewColumn.Beside, true);
  }

  private async buildHtml(problem: CsesProblem): Promise<string> {
    try {
      const response = await axios.get<string>(problem.taskUrl, {
        timeout: 15000,
        responseType: "text"
      });
      const $ = cheerio.load(response.data);
      const title = this.cleanText($("h1").first().text()) || problem.name;
      const constraints = $(".task-constraints li")
        .toArray()
        .map((element) => `<li>${$(element).html() ?? ""}</li>`)
        .join("");

      const statementNode = $(".md").first().clone();
      statementNode.find("script,style,link").remove();
      statementNode.find("[src]").each((_, element) => {
        const src = $(element).attr("src");
        if (src && src.startsWith("/")) {
          $(element).attr("src", `https://cses.fi${src}`);
        }
      });
      statementNode.find("[href]").each((_, element) => {
        const href = $(element).attr("href");
        if (href && href.startsWith("/")) {
          $(element).attr("href", `https://cses.fi${href}`);
        }
      });

      const statementHtml = statementNode.html() ?? "<p>No statement found.</p>";
      return this.renderWebview(problem, title, constraints, statementHtml);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.outputChannel.appendLine(`Failed to fetch problem statement for ${problem.id}: ${message}`);
      return this.renderWebview(
        problem,
        problem.name,
        "",
        `<p>Unable to load problem statement.</p><p><a href="${problem.taskUrl}">${problem.taskUrl}</a></p>`
      );
    }
  }

  private renderWebview(problem: CsesProblem, title: string, constraintsHtml: string, statementHtml: string): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https:; script-src 'unsafe-inline' https:; img-src https: data:; font-src https:; connect-src https:;">
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${this.escapeHtml(title)}</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" />
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js"></script>
  <style>
    body { background: var(--vscode-editor-background); color: var(--vscode-editor-foreground); font-family: var(--vscode-font-family); padding: 16px; line-height: 1.5; }
    h1, h2, h3 { color: var(--vscode-editor-foreground); }
    a { color: var(--vscode-textLink-foreground); }
    pre, code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); }
    pre { padding: 8px; border-radius: 6px; overflow: auto; }
    .meta { color: var(--vscode-descriptionForeground); margin-bottom: 12px; }
  </style>
</head>
<body>
  <h1>${this.escapeHtml(title)}</h1>
  <div class="meta">Problem ID: ${this.escapeHtml(problem.id)} | <a href="${problem.taskUrl}">Open original page</a></div>
  ${constraintsHtml ? `<ul>${constraintsHtml}</ul>` : ""}
  <hr />
  <div>${statementHtml}</div>
  <script>
    document.addEventListener("DOMContentLoaded", function () {
      if (typeof katex === "undefined") {
        return;
      }
      var elements = document.querySelectorAll(".math");
      elements.forEach(function (element) {
        try {
          katex.render(element.textContent || "", element, {
            displayMode: element.classList.contains("math-display"),
            throwOnError: false
          });
        } catch (_) {
          // Keep original text if rendering fails.
        }
      });
    });
  </script>
</body>
</html>`;
  }

  private cleanText(value: string): string {
    return value.replace(/\s+/g, " ").trim();
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
}
