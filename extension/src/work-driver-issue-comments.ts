/** What the cycle did with the host's blob: the result's `comments` field. */
export interface CommentsReport {
  read: boolean;
  count: number;
  bytes: number;
  dropped: number;
  reason?: string;
}

/** Explore's record of it, once per explore run: the NDJSON line and the result field. */
export type IssueCommentsEvent = { kind: "issue-comments"; at: number } & CommentsReport;
