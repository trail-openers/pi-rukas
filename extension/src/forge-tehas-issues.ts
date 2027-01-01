/**
 * forge-tehas-issues — the issue half of the tehas backend's operation surface.
 *
 * Split from `forge-tehas.ts` along the same seam `forge-label-ops.ts` and
 * `forge-ci.ts` take: a module that receives the adapter's run seams and
 * returns the methods the Forge object spreads in. Keeping the issue family
 * here puts the two-record model in one file: on GitHub an issue is BOTH a
 * blueprint (content) and a ticket (labels, keyed by the issue number), so the
 * view is two reads merged, creation is a create plus one `ticket mark` per
 * label, and the full-text read applies the author rule to `blueprint comments`
 * rows — facts no other family shares.
 */

import { FORGE_LIST_LIMIT } from "./forge-commands.ts";
import {
  TehasForgeError,
  mapTehasComment,
  mapTehasIssue,
  mapTehasIssueRows,
  tehasMarkNames,
  tehasMarkedBodies,
  tehasRows,
} from "./forge-mapping-tehas.ts";
import type { TehasEnvelope } from "./forge-mapping-tehas.ts";
import { issueText as joinIssueText, overflowMarker } from "./forge-overflow.ts";
import {
  blueprintCommentCmd,
  blueprintCommentsCmd,
  blueprintCreateCmd,
  blueprintEditCmd,
  blueprintSearchCmd,
  blueprintViewCmd,
  ticketMarkCmd,
  ticketRecentCmd,
  ticketViewCmd,
} from "./forge-tehas-commands.ts";
import type {
  IssueListOpts,
  NormalizedComment,
  NormalizedIssue,
  NormalizedLabel,
} from "./forge-types.ts";

/** The seams the issue family runs through — the adapter's own closures. */
export interface TehasIssueDeps {
  runData: (argv: string[], ctx: string) => Promise<unknown>;
  runRaw: (argv: string[], ctx: string) => Promise<string>;
  runEnvelope: (argv: string[], ctx: string) => Promise<{ env: TehasEnvelope; text: string }>;
  checkPublicText: (label: string, text: string) => Promise<{ text: string }>;
  withBodyFile: <T>(
    prefix: string,
    body: string,
    withFile: (file: string) => Promise<T>,
  ) => Promise<T>;
  commentAnswer: (env: TehasEnvelope, text: string) => string;
}

/** The issue methods, built once and spread into the tehas Forge object. */
export function tehasIssueMethods(deps: TehasIssueDeps) {
  const { runData, runRaw, runEnvelope, checkPublicText, withBodyFile, commentAnswer } = deps;

  /** The thread rows of `blueprint comments N` (optionally `--mine`). */
  const commentRows = (number: number, mine: boolean): Promise<unknown[]> =>
    runData(blueprintCommentsCmd(number, mine), `blueprint comments ${String(number)}`).then(
      (data) => tehasRows(data, ["comments"], `blueprint comments ${String(number)}`),
    );

  /** `ticket recent` has no page argument or cursor. A short answer is complete;
   * a truncated answer is refused rather than replayed as though it were all. */
  const listAll = async (listOpts?: IssueListOpts): Promise<NormalizedIssue[]> => {
    if (listOpts?.label !== undefined) throw new Error("ticket recent cannot list issues by label");
    const { env } = await runEnvelope(ticketRecentCmd(listOpts?.state), "ticket recent");
    const rows = mapTehasIssueRows(env.data, ["issues", "tickets"], "ticket recent");
    if (env.more === true)
      throw new Error("ticket recent is truncated; a complete issue listing is not available");
    if (rows.length >= FORGE_LIST_LIMIT && env.more !== false)
      throw new Error("ticket recent did not say whether more issues exist");
    return rows;
  };

  return {
    // The view is two reads merged into one answer: the blueprint carries the
    // content and the ticket carries the labels. A ticket the host will not
    // answer is an unread issue view, not an issue without labels.
    issueView: async (number: number): Promise<NormalizedIssue> => {
      const ctx = `blueprint view ${String(number)}`;
      const issue = mapTehasIssue(await runData(blueprintViewCmd(number), ctx), ctx);
      const ticketCtx = `ticket view ${String(number)}`;
      const ticket = await runData(ticketViewCmd(number), ticketCtx);
      return {
        ...issue,
        labels: tehasMarkNames(ticket, ticketCtx).map(toMarkLabel),
      };
    },

    issueComments: async (number: number): Promise<NormalizedComment[]> =>
      (await commentRows(number, false)).map((row) =>
        mapTehasComment(row, `blueprint comments ${String(number)}`),
      ),

    // `--mine` first; a host that does not back it yet (exit 78) falls back to
    // the full thread filtered by each row's own `by_me`. A row without `by_me`
    // is not claimed as ours: silence on ownership reads as "not mine".
    ownIssueComments: async (number: number): Promise<string[]> => {
      let rows: unknown[];
      try {
        rows = await commentRows(number, true);
      } catch (err) {
        if (err instanceof TehasForgeError && (err.kind === "unsupported" || err.exitCode === 78)) {
          rows = (await commentRows(number, false)).filter(
            (row) =>
              typeof row === "object" &&
              row !== null &&
              (row as Record<string, unknown>).by_me === true,
          );
        } else {
          throw err;
        }
      }
      return rows
        .map((row) =>
          typeof row === "object" &&
          row !== null &&
          typeof (row as Record<string, unknown>).body === "string"
            ? ((row as Record<string, unknown>).body as string)
            : undefined,
        )
        .filter((body): body is string => body !== undefined);
    },

    // The one full-text read, mirroring forge-issue-text's rule for the tehas
    // shapes: the description is read FIRST and its author decides which marked
    // comments count; a thread that cannot be read while the description points
    // at the overflow throws rather than passing a half spec off as complete.
    issueText: async (number: number): Promise<string> => {
      const ctx = `blueprint view ${String(number)}`;
      const view = await runData(blueprintViewCmd(number), ctx)
        .then((data) => ({
          body:
            typeof data === "object" &&
            data !== null &&
            typeof (data as Record<string, unknown>).body === "string"
              ? ((data as Record<string, unknown>).body as string)
              : "",
          author: authorOfRecord(data),
        }))
        .catch(() => undefined);
      const body = view?.body ?? "";
      const thread = await commentRows(number, false).catch(() => undefined);
      if (thread === undefined && body.includes(overflowMarker())) {
        throw new Error(
          `issue ${String(number)}'s description says its full spec is the first comment marked "${overflowMarker()}", but the comment read did not answer — refusing to pass the description alone off as the issue's full text`,
        );
      }
      const marked = tehasMarkedBodies(thread ?? [], view?.author).filter((m) => m !== body);
      return joinIssueText(body, marked);
    },

    issueSearch: async (
      query: string,
      searchOpts?: { allStates?: boolean },
    ): Promise<NormalizedIssue[]> =>
      mapTehasIssueRows(
        await runData(
          blueprintSearchCmd(query, searchOpts?.allStates === true ? "all" : undefined),
          "blueprint search",
        ),
        ["issues", "blueprints"],
        "blueprint search",
      ),

    issueList: async (listOpts?: IssueListOpts): Promise<NormalizedIssue[]> => {
      // Answering with unfiltered rows would read as "no issue has this label".
      if (listOpts?.label !== undefined)
        throw new Error("ticket recent cannot list issues by label");
      return mapTehasIssueRows(
        await runData(ticketRecentCmd(listOpts?.state), "ticket recent"),
        ["issues", "tickets"],
        "ticket recent",
      );
    },

    issueListAll: listAll,

    // Raw twins: the SAME builders, answering the whole envelope text as
    // printed — the mapped rows cannot show page-boundary truncation, the
    // envelope's `more` (kept in the bytes) and the cap note can.
    issueListRaw: (listOpts?: { state?: string }): Promise<string> =>
      runRaw(ticketRecentCmd(listOpts?.state), "ticket recent"),

    issueSearchRaw: (query: string, searchOpts?: { allStates?: boolean }): Promise<string> =>
      runRaw(
        blueprintSearchCmd(query, searchOpts?.allStates === true ? "all" : undefined),
        "blueprint search",
      ),

    // Every body/title this family publishes goes through the public-only gate
    // first — the in-process exec the tool_call hook never sees.
    issueCreate: async (
      title: string,
      body: string,
      fileOpts?: { labels?: string[]; claimSuffix?: string },
    ): Promise<NormalizedIssue> => {
      const checkedTitle = (await checkPublicText("issue title", title)).text;
      const checkedBody = (await checkPublicText("issue body", body)).text;
      const ctx = "blueprint create";
      const data = await withBodyFile("blueprint-create", checkedBody, (file) =>
        runData(blueprintCreateCmd(checkedTitle, file), ctx),
      );
      const issue = mapTehasIssue(data, ctx);
      // Labels are the ticket's half of the issue: `ticket mark KEY M` per
      // label, where on GitHub the ticket KEY is the issue number itself.
      // A mark failure after the create is a compound-step refusal, not the
      // mark's own: the generic retry sentence on a mark refusal points at a
      // fresh create, which would file a duplicate blueprint.
      const labels = fileOpts?.labels ?? [];
      for (const [i, label] of labels.entries()) {
        try {
          await runEnvelope(ticketMarkCmd(issue.number, label), "ticket mark");
        } catch (err) {
          throw partialMarksRefusal(issue.number, labels.slice(i), err);
        }
      }
      return { ...issue, labels: labels.map(toMarkLabel) };
    },

    issueEdit: async (number: number, body: string): Promise<NormalizedIssue> => {
      const checked = (await checkPublicText("issue body", body)).text;
      const ctx = `blueprint edit ${String(number)}`;
      const data = await withBodyFile("blueprint-edit", checked, (file) =>
        runData(blueprintEditCmd(number, file), ctx),
      );
      return mapTehasIssue(data, ctx);
    },

    issueComment: async (number: number, body: string): Promise<string> => {
      const checked = (await checkPublicText("issue comment", body)).text;
      const ctx = `blueprint comment ${String(number)}`;
      return withBodyFile("blueprint-comment", checked, (file) =>
        runEnvelope(blueprintCommentCmd(number, file), ctx).then(({ env, text }) =>
          commentAnswer(env, text),
        ),
      );
    },
  };
}

/** A mark name → NormalizedLabel: tehas marks are keyed by name, no id/color. */
function toMarkLabel(name: string): NormalizedLabel {
  return { name, id: undefined, color: undefined, description: undefined };
}

/**
 * The refusal for a create whose marks did not all land. A plain mark failure
 * carries its own retry instruction, which for this compound step points the
 * caller back at `issueCreate` and files a duplicate blueprint — so the
 * refusal replaces it: it names the created number, lists the labels that are
 * missing, and says in place of the retry sentence to mark the existing issue
 * instead of creating again. The mark failure's kind and exit code stay
 * visible on the error; its own message is not quoted, because that message
 * is the instruction this refusal overrides.
 */
function partialMarksRefusal(number: number, pending: string[], err: unknown): TehasForgeError {
  const source = err instanceof TehasForgeError ? err : undefined;
  const kind = source?.kind ?? "unavailable";
  const origin = `${kind}${source?.exitCode === undefined ? "" : ` exit ${String(source.exitCode)}`}`;
  const missing = pending.map((label) => `"${label}"`).join(", ");
  return new TehasForgeError(
    kind,
    `tehas-forge ticket mark: issue ${String(number)} was created but ${pending.length === 1 ? "label" : "labels"} ${missing} did not land (${origin}) — do not create again — mark the existing issue instead: run \`ticket mark ${String(number)} <label>\` for each missing label`,
    source?.detail,
    source?.exitCode,
  );
}

/** The author of a blueprint record: the mechanical form names it plainly. */
function authorOfRecord(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const a = (data as Record<string, unknown>).author;
  if (typeof a === "string") return a !== "" ? a : undefined;
  if (typeof a === "object" && a !== null) {
    const o = a as Record<string, unknown>;
    for (const key of ["login", "username", "name"]) {
      const v = o[key];
      if (typeof v === "string" && v !== "") return v;
    }
  }
  return undefined;
}
