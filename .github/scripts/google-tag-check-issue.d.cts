// Hand-written declaration for google-tag-check-issue.cjs, which stays plain
// CommonJS because actions/github-script require()s it at runtime; the types
// exist only for google-tag-check-issue.test.ts.
export type TrackedIssueOrPullRequest = {
  number: number;
  body?: string | null;
  pull_request?: unknown;
};

export type GoogleTagCheckGithub = {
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

export type GoogleTagCheckContext = {
  repo: { owner: string; repo: string };
  serverUrl: string;
  runId: number;
};

export type GoogleTagCheckCore = {
  info: (message: string) => void;
  warning: (message: string) => void;
};

export type GoogleTagCheckScriptArgs = {
  github: GoogleTagCheckGithub;
  context: GoogleTagCheckContext;
  core: GoogleTagCheckCore;
};

export function notifyGoogleTagCheckFailure(
  args: GoogleTagCheckScriptArgs,
): Promise<void>;
export function closeResolvedGoogleTagCheckFailure(
  args: GoogleTagCheckScriptArgs,
): Promise<void>;
export const ISSUE_TITLE: string;
export const GOOGLE_TAG_CHECK_LABEL: string;
export const ISSUE_MARKER: string;
