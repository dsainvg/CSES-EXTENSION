export type SupportedLanguage = "C" | "C++" | "Python" | "JavaScript" | "OCaml";

export interface CsesProblem {
  id: string;
  name: string;
  category: string;
  taskUrl: string;
  testUrl: string;
}

export interface TesterConfig {
  defaultLanguage: SupportedLanguage;
  cppCompiler: string;
  cppFlags: string;
  pythonCommand: string;
  nodeCommand: string;
  ocamlCompiler: string;
  openProblemInBrowserOnSelect: boolean;
  sessionCookie: string;
  testTimeoutMs: number;
  problemListCacheTtlHours: number;
}

export interface LanguageTemplate {
  extension: string;
  languageId: string;
  content: (problemName: string, problemId: string) => string;
}

export interface TestCaseResult {
  name: string;
  passed: boolean;
  timedOut: boolean;
  executionTimeMs: number;
  expected: string;
  actual: string;
  stderr: string;
}

export interface TestRunSummary {
  sourceFile: string;
  problemId: string;
  testsDirectory: string;
  results: TestCaseResult[];
  passed: number;
  failed: number;
  totalTimeMs: number;
  averageTimeMs: number;
}

export interface ActiveTestContext {
  sourceFile: string;
  problemId: string;
  testsDirectory: string;
}
