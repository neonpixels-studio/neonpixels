// Hand-written declaration for security-txt-expiry-issue.cjs, which stays plain
// CommonJS because actions/github-script require()s it at runtime; the types
// exist only for security-txt-expiry-issue.test.ts.
export type TrackedIssueOrPullRequest = {
  number: number;
  body?: string | null;
  pull_request?: unknown;
};

export type SecurityTxtGithub = {
  rest: {
    issues: {
      listForRepo: (params: {
        owner: string;
        repo: string;
        state: string;
        labels: string;
        per_page: number;
      }) => Promise<{ data: TrackedIssueOrPullRequest[] }>;
      create: (params: {
        owner: string;
        repo: string;
        title: string;
        labels: string[];
        body: string;
      }) => Promise<{ data: { number: number } }>;
      update: (params: {
        owner: string;
        repo: string;
        issue_number: number;
        state: string;
      }) => Promise<unknown>;
      createComment: (params: {
        owner: string;
        repo: string;
        issue_number: number;
        body: string;
      }) => Promise<unknown>;
    };
  };
};

export type SecurityTxtContext = {
  repo: { owner: string; repo: string };
  serverUrl: string;
  runId: number;
};

export type SecurityTxtCore = {
  info: (message: string) => void;
  warning: (message: string) => void;
};

export type SecurityTxtScriptArgs = {
  github: SecurityTxtGithub;
  context: SecurityTxtContext;
  core: SecurityTxtCore;
};

export function notifySecurityTxtExpiry(
  args: SecurityTxtScriptArgs,
): Promise<void>;
export function closeResolvedSecurityTxtExpiry(
  args: SecurityTxtScriptArgs,
): Promise<void>;
export const ISSUE_TITLE: string;
export const SECURITY_TXT_EXPIRY_LABEL: string;
export const ISSUE_MARKER: string;
