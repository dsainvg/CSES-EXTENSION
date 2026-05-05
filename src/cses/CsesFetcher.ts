import axios from "axios";
import * as cheerio from "cheerio";
import * as vscode from "vscode";
import { CsesProblem } from "../types";

interface CachedProblems {
  schemaVersion: number;
  fetchedAt: number;
  problems: CsesProblem[];
}

const PROBLEM_LIST_URL = "https://cses.fi/problemset/list/";
const TASK_URL = "https://cses.fi/problemset/task";
const TEST_URL = "https://cses.fi/problemset/tests";
const CACHE_KEY = "csesTester.problemListCache";
const CACHE_SCHEMA_VERSION = 2;

export class CsesFetcher {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly outputChannel: vscode.OutputChannel
  ) {}

  public async getProblemList(forceRefresh = false): Promise<CsesProblem[]> {
    const cacheTtlHours = Math.max(0, vscode.workspace.getConfiguration("csesTester").get<number>("problemListCacheTtlHours", 6));
    const cacheTtlMs = cacheTtlHours * 60 * 60 * 1000;
    const cached = this.context.globalState.get<CachedProblems>(CACHE_KEY);
    if (
      !forceRefresh &&
      cached &&
      cached.schemaVersion === CACHE_SCHEMA_VERSION &&
      Date.now() - cached.fetchedAt < cacheTtlMs
    ) {
      return cached.problems;
    }

    const response = await axios.get<string>(PROBLEM_LIST_URL, {
      timeout: 15000,
      responseType: "text"
    });
    const problems = this.parseProblemList(response.data);

    await this.context.globalState.update(CACHE_KEY, {
      schemaVersion: CACHE_SCHEMA_VERSION,
      fetchedAt: Date.now(),
      problems
    } satisfies CachedProblems);

    return problems;
  }

  public async downloadProblemTests(problemId: string, sessionCookie: string): Promise<Buffer> {
    const headers: Record<string, string> = {};
    const cookie = sessionCookie.trim();
    if (cookie) {
      headers.Cookie = cookie.includes("=") ? cookie : `PHPSESSID=${cookie}`;
    }

    const candidates = [
      `${TEST_URL}/${problemId}/`,
      `${TEST_URL}/${problemId}.zip`,
      `${TASK_URL}/${problemId}/tests/`,
      `${TASK_URL}/${problemId}/download/`
    ];

    for (const url of candidates) {
      try {
        const response = await axios.get<ArrayBuffer>(url, {
          responseType: "arraybuffer",
          timeout: 20000,
          headers,
          validateStatus: () => true
        });
        if (response.status >= 400) {
          continue;
        }
        const buffer = Buffer.from(response.data);
        if (this.isZipBuffer(buffer)) {
          return buffer;
        }
      } catch {
        continue;
      }
    }

    throw new Error(
      `Could not download tests for ${problemId}. Configure csesTester.sessionCookie (PHPSESSID) and retry.`
    );
  }

  public async clearProblemCache(): Promise<void> {
    await this.context.globalState.update(CACHE_KEY, undefined);
    this.outputChannel.appendLine("Cleared cached CSES problem list.");
  }

  private parseProblemList(html: string): CsesProblem[] {
    const $ = cheerio.load(html);
    const parsed: CsesProblem[] = [];
    const seenIds = new Set<string>();
    let currentCategory = "Uncategorized";

    $("h2, h3, a[href*='/problemset/task/']").each((_, element) => {
      const tagName = (element.tagName ?? "").toLowerCase();
      if (tagName === "h2" || tagName === "h3") {
        currentCategory = this.cleanText($(element).text()) || "Uncategorized";
        return;
      }

      const problem = this.parseProblemAnchor($(element), currentCategory);
      if (problem && !seenIds.has(problem.id)) {
        seenIds.add(problem.id);
        parsed.push(problem);
      }
    });

    if (parsed.length === 0) {
      this.outputChannel.appendLine("Falling back to global anchor parsing for CSES problem list.");
      $('a[href*="/problemset/task/"]').each((_, element) => {
        const problem = this.parseProblemAnchor($(element), "Uncategorized");
        if (problem && !seenIds.has(problem.id)) {
          seenIds.add(problem.id);
          parsed.push(problem);
        }
      });
    }

    return parsed;
  }

  private parseProblemAnchor(anchor: cheerio.Cheerio<any>, category: string): CsesProblem | null {
    const href = anchor.attr("href");
    if (!href) {
      return null;
    }
    const match = href.match(/task\/(\d+)/);
    if (!match) {
      return null;
    }

    const id = match[1];
    const name = this.cleanText(anchor.text());
    if (!name) {
      return null;
    }

    return {
      id,
      name,
      category,
      taskUrl: `${TASK_URL}/${id}`,
      testUrl: `${TEST_URL}/${id}/`
    };
  }

  private cleanText(value: string): string {
    return value.replace(/\s+/g, " ").trim();
  }

  private isZipBuffer(buffer: Buffer): boolean {
    return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  }
}
