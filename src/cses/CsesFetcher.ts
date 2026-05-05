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
const TEST_API_BASE_URL = "https://cses-tests.pages.dev";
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

  public async downloadProblemTests(problemId: string, _sessionCookie: string): Promise<Buffer[]> {
    const primary = await this.fetchBuffer(`${TEST_API_BASE_URL}/link/${problemId}`);
    if (primary) {
      if (this.isZipBuffer(primary)) {
        return [primary];
      }

      const jsonPayload = this.tryParseJson(primary);
      if (jsonPayload) {
        const multipartIds = this.parseMultipartIds(jsonPayload);
        if (multipartIds.length > 0) {
          const archives: Buffer[] = [];
          for (const multipartId of multipartIds) {
            const archive = await this.fetchBuffer(`${TEST_API_BASE_URL}/${multipartId}.zip`);
            if (!archive || !this.isZipBuffer(archive)) {
              throw new Error(`Multipart archive ${multipartId}.zip is unavailable.`);
            }
            archives.push(archive);
          }
          return archives;
        }
      }
    }

    const checkResponse = await this.fetchJson(`${TEST_API_BASE_URL}/check/${problemId}`);
    if (checkResponse && typeof checkResponse === "object" && checkResponse !== null) {
      const links = (checkResponse as { links?: unknown }).links;
      if (Array.isArray(links) && links.length > 0) {
        const archives: Buffer[] = [];
        for (const link of links) {
          if (typeof link !== "string") {
            continue;
          }
          const archive = await this.fetchBuffer(link);
          if (archive && this.isZipBuffer(archive)) {
            archives.push(archive);
          }
        }
        if (archives.length > 0) {
          return archives;
        }
      }
    }

    const direct = await this.fetchBuffer(`${TEST_API_BASE_URL}/${problemId}.zip`);
    if (direct && this.isZipBuffer(direct)) {
      return [direct];
    }

    throw new Error(`Could not download tests for ${problemId} from ${TEST_API_BASE_URL}.`);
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
      testUrl: `${TEST_API_BASE_URL}/link/${id}`
    };
  }

  private cleanText(value: string): string {
    return value.replace(/\s+/g, " ").trim();
  }

  private isZipBuffer(buffer: Buffer): boolean {
    return buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  }

  private async fetchBuffer(url: string): Promise<Buffer | null> {
    try {
      const response = await axios.get<ArrayBuffer>(url, {
        responseType: "arraybuffer",
        timeout: 20000,
        validateStatus: () => true
      });
      if (response.status >= 400) {
        return null;
      }
      return Buffer.from(response.data);
    } catch {
      return null;
    }
  }

  private async fetchJson(url: string): Promise<unknown | null> {
    try {
      const response = await axios.get<unknown>(url, {
        timeout: 20000,
        validateStatus: () => true
      });
      if (response.status >= 400) {
        return null;
      }
      return response.data;
    } catch {
      return null;
    }
  }

  private tryParseJson(buffer: Buffer): unknown | null {
    try {
      return JSON.parse(buffer.toString("utf8"));
    } catch {
      return null;
    }
  }

  private parseMultipartIds(jsonPayload: unknown): string[] {
    if (Array.isArray(jsonPayload)) {
      return jsonPayload
        .map((value) => (typeof value === "string" || typeof value === "number" ? String(value).trim() : ""))
        .filter((value) => value.length > 0);
    }

    if (typeof jsonPayload === "object" && jsonPayload !== null) {
      const files = (jsonPayload as { files?: unknown }).files;
      if (Array.isArray(files)) {
        const ids = files
          .map((value) => (typeof value === "string" || typeof value === "number" ? String(value).trim() : ""))
          .filter((id) => id.length > 0);
        if (ids.length > 0) {
          return ids;
        }
      }

      const links = (jsonPayload as { links?: unknown }).links;
      if (Array.isArray(links)) {
        return links
          .map((link) => {
            if (typeof link !== "string") {
              return "";
            }
            const match = link.match(/\/(\d+)\.zip$/);
            return match?.[1] ?? "";
          })
          .filter((id) => id.length > 0);
      }
    }

    return [];
  }
}
