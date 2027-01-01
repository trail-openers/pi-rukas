/**
 * forge-writes — the forge adapter's body-publishing family: the two guarantees
 * the forge layer holds about every body it sends (refuse a path-token body,
 * confirm the stored text after the write).
 *
 * Split from `forge.ts` at the writes seam (AGENTS.md §12), in the same shape
 * `forge-issue-create.ts` and `forge-pr-create.ts` already take: the module
 * receives the adapter's `run`, `withBodyFile` and `checkPublicText` closures, so
 * the exec policy, the public-only gate and the temp-file lifecycle stay the
 * adapter's, and this file owns only what a body write does before and after the
 * command. `forgeWrites()` returns the methods the Forge object spreads in.
 *
 * ## Why the guarantees live HERE and not in a builder
 *
 * In a self-hosted GitLab field run, comments landed whose whole body was the
 * literal text `@` plus a file path. The writers that produced them are fixed; the
 * gap was that the rule against it was prose in the comment beside `withBodyFile`,
 * no check compared what the forge stored with what was sent, and the merge guard's
 * disclosure condition therefore refused a round-capped merge for a reason nobody
 * stated — a body stored as `@/tmp/…/body.md` carries no disclosure marker, so the
 * marker test fails closed for the wrong reason.
 *
 * Every body any writer publishes reaches this file, because every body-bearing
 * command takes either a temp file from the adapter's `withBodyFile` or one argv
 * element whose text came from that same string. That makes it the one place the
 * rule can hold for every comment, note, issue-create and issue-edit writer on
 * both forges — present and future — rather than being re-stated at each call site
 * and forgotten at the next. The rule itself is `forge-body-transport.ts`; this
 * file is where it is enforced and where the confirmation's reads are wired.
 */

import {
  pathTokenBodyRefusal,
  readBackEnabled,
  readBackStoredText,
  refusePathTokenBody,
} from "./forge-body-transport.ts";
import type { BodyWriter, StoredTextInput } from "./forge-body-transport.ts";
import * as cmds from "./forge-commands.ts";
import type { PublicTextCheck } from "./forge-comments.ts";
import type { ForgeType } from "./forge-detect.ts";
import { createIssue } from "./forge-issue-create.ts";
import { asRecord, mapGhIssue, mapGlIssue } from "./forge-mapping.ts";
import { createPullRequest } from "./forge-pr-create.ts";
import {
  readStoredCommentRows,
  readStoredIssueBody,
  readStoredPrBody,
  storedRowIdFromReply,
  storedTextFromReply,
} from "./forge-read-back.ts";
import type { ReadBackRun } from "./forge-read-back.ts";
import type { FileIssueOpts, NormalizedIssue, NormalizedPullRequest } from "./forge-types.ts";
import { trace } from "./trace.ts";

/** The adapter's `run` seam, argv-capable, as `createForge` closes over it. */
export type WriteRun = <T>(
  cmd: string | { cmd: string; argv?: string[] },
  map: (stdout: string) => T,
  extra?: { env?: NodeJS.ProcessEnv; maxBuffer?: number },
) => Promise<T>;

/** The adapter's public-text check, threaded in so a body is judged once, here. */
export type WriteCheck = (label: string, text: string) => Promise<PublicTextCheck>;

/** Write the body to a scratch file and hand its path to `use`. */
export type WriteWithBodyFile = <T>(
  prefix: string,
  body: string,
  withFile: (file: string) => Promise<T>,
) => Promise<T>;

/**
 * A mapper's outcome, kept rather than thrown.
 *
 * The write's own verdict — did the forge store what was sent? — is decided BEFORE
 * the reply is interpreted as a row, so a mapper that cannot read the bytes neither
 * hides a stored path reference behind a parse error nor turns a post the forge
 * honoured into a failure whose message is the parser's.
 */
type Mapped<R> = { ok: true; value: R } | { ok: false; error: string };

/** What the write family needs from the adapter — nothing else. */
export interface ForgeWritesDeps {
  forge: ForgeType;
  run: WriteRun;
  withBodyFile: WriteWithBodyFile;
  checkPublicText: WriteCheck;
  /** The env the GitLab creates are exec'd with (the run's own credentials). */
  createEnv: () => { env: Record<string, string> };
}

/**
 * Compare what the forge stored with what was sent, and say what the answer means.
 *
 * A disagreement is a failed write and THROWS — that is the whole point: the
 * original defect answered 201 and printed a URL the mapper turned into a real
 * issue number, so exit status was never the evidence a write landed. A read that
 * could not be made is TRACED and the write still counts: an unconfirmed post is
 * not a failed post, and a forge the layer cannot read must not turn good bytes
 * into an error. Both arms name the writer, because the field run produced a pile
 * of path-shaped comments with nothing naming which post path made them.
 */
async function confirm(
  writer: BodyWriter,
  sent: string,
  readStored: () => StoredTextInput[] | Promise<StoredTextInput[]>,
  outcome: string,
  forge: ForgeType,
  ownRowId?: string | number,
): Promise<void> {
  // The named mutant switch: with it off, the read-back is not run at all and the
  // write reports as posted on the forge's word alone — the state the field run sat
  // in, where a 201 and a URL were the only evidence anybody had. `test-forge-
  // body-transport.ts` drives it to prove the rows below are the read-back's and not
  // decoration.
  if (!readBackEnabled()) return;
  const back = await readBackStoredText(writer, sent, readStored, forge, ownRowId);
  if (back.ok === false) throw new Error(back.reason);
  if (back.ok !== true) trace(`${back.reason} (${outcome})`);
}

/**
 * The stored texts a write's confirmation may compare against, or the reason there
 * are none — thrown, so the transport sees it as the read it could not make.
 *
 * The rule the transport applies is satisfied by the post's own row when it equals
 * what was sent — an author who posts while the confirmation is in flight puts their
 * own row on top of ours, and comparing only the newest row would call our good post a
 * failed write. A single stored text (a GitLab write's own reply carries one) is
 * still just a page of one, and a create whose issue answered no description is a
 * read that said nothing: a NAMED SKIP, never a create error whose retry files a
 * duplicate in public.
 */
function requireStored(found: StoredTextInput[] | undefined): StoredTextInput[] {
  if (found === undefined) throw new Error("the forge gave no stored text for this write");
  return found;
}

/**
 * The one fence a body passes on its way to a comment or note command.
 *
 * Refused before a command is built, so a path-token body touches no temp file and
 * no network. Posted through the adapter's own `withBodyFile`. Then confirmed
 * against the stored text — the write's own reply first, because on GitLab a
 * `glab api` write answers with the row it created and that reply is read at the
 * moment the forge answered rather than at a later moment the comment may have
 * moved; the fallback read is for the replies that carry no text at all (every
 * GitHub post prints the comment's URL and nothing else).
 *
 * Returns the mapper's outcome and the raw reply so the writer decides what to do
 * with each; the read-back has already had its say and thrown if the forge
 * disagreed.
 */
async function postBody<T>(
  deps: ForgeWritesDeps,
  writer: BodyWriter,
  body: string,
  opts: {
    /** Build the write's command from the body file's path. */
    command: (file: string) => string | { cmd: string; argv?: string[] };
    /** Map the reply to the value this seam returns. */
    map: (stdout: string) => T;
    /** The field of a GitLab write's own reply that carries the stored text. */
    replyField?: string;
    readStored: () => Promise<StoredTextInput[] | undefined>;
  },
): Promise<{ mapped: Mapped<T>; reply: string }> {
  if (refusePathTokenBody(body)) throw new Error(pathTokenBodyRefusal(writer, body));
  // The confirmation's source is the RAW reply the forge answered, captured here
  // rather than read off a mapped result: a mapped value is a normalisation, so
  // comparing one against the sent text would compare two different things. The
  // caller therefore supplies the COMMAND (which needs the body file's path) and the
  // MAP separately.
  //
  // The map runs inside a `try` and its outcome is kept rather than thrown, because
  // the two questions this seam answers are ordered: did the forge store what was
  // sent, and only then what does its reply mean as a row. A mapper that cannot read
  // the bytes must not stand between the reader and a stored path reference — the
  // bytes that hold the pointer are the evidence — and must not turn a post the forge
  // honoured into a failure whose message is the parser's.
  // The mapper's outcome, KEPT rather than thrown: the write's own verdict (did the
  // forge store what was sent?) is decided first, so a mapper that cannot read the
  // bytes neither hides a stored path reference behind a parse error nor turns a post
  // the forge honoured into a failure whose message is the parser's.
  let outcome: Mapped<T> = { ok: false, error: "the command produced no reply" };
  let reply = "";
  // Read back through functions, not the variables: TS narrows an assignment-only
  // `let` to the arm it saw at initialisation and reports the success arm as
  // `never` at the comparison below, which is a checker artefact of the closure
  // assignment and no statement about the code.
  const mapperOutcome = (): Mapped<T> => outcome;
  await deps.withBodyFile<Mapped<T>>(writer, body, async (file) => {
    const out = await deps.run<Mapped<T>>(opts.command(file), (stdout) => {
      reply = stdout;
      try {
        return { ok: true as const, value: opts.map(stdout) };
      } catch (err) {
        // The parse failure is kept to re-raise ONLY after the comparison has had
        // its say, so a refused write never hides behind it and a good post never
        // blames the parser.
        return { ok: false as const, error: (err as Error)?.message ?? String(err) };
      }
    });
    outcome = out;
    return out;
  });
  // The read-back is part of the post, not a courtesy the writer may skip: a body
  // the forge did not store is a failed write however well the command ran.
  await confirmPost(deps, writer, body, reply, opts);
  return { mapped: mapperOutcome(), reply };
}

/**
 * The read-back for a write that already landed: ask the forge what it stored and
 * compare, throwing on a disagreement and tracing a read it could not make.
 *
 * Separated from the post so a writer whose reply carries no stored text at all (a
 * create, which answers a URL line) can run the same comparison over its own raw
 * reply without rebuilding the command.
 */
async function confirmPost(
  deps: ForgeWritesDeps,
  writer: BodyWriter,
  body: string,
  reply: string,
  opts: { replyField?: string; readStored?: () => Promise<StoredTextInput[] | undefined> },
): Promise<void> {
  // The switch is consulted BEFORE the fallback read, not after it: with the
  // guarantees off this seam must issue exactly the command it issued before the
  // read-back existed, and a read awaited ahead of the check leaves one extra command
  // on the unguarded baseline the switch is supposed to reproduce byte for byte.
  if (!readBackEnabled()) return;
  const stored =
    opts.replyField === undefined
      ? undefined
      : storedTextFromReply(deps.forge, reply, opts.replyField);
  // A fallback read is consulted only for a reply that carried NO stored text. A
  // reply that DID carry some but disagrees is a verdict already, and re-reading a
  // mutable row at a later moment could turn a real disagreement into an agreement —
  // the lie this whole module exists to refuse. So `undefined` means "the reply said
  // nothing", never "the reply was unreadable". The fallback read answers the whole
  // thread's rows (a single text from a write's own reply is the one row it kept),
  // and the rule below is satisfied by the post's own row that equals what was sent.
  const found: StoredTextInput[] | undefined =
    stored === undefined ? await opts.readStored?.() : [stored];
  // The write's own verdict comes first, from the raw bytes: a stored path reference
  // or any other disagreement throws whatever the mapper made of the reply.
  await confirm(
    writer,
    body,
    async () => requireStored(found),
    "write reported as posted",
    deps.forge,
    stored === undefined ? storedRowIdFromReply(reply) : undefined,
  );
}

/** The mapper's outcome becomes the seam's value, or the named refusal it earned. */
function unwritten<T>(writer: BodyWriter, mapped: Mapped<T>): T {
  if (mapped.ok === false)
    throw new Error(`forge ${writer}: the forge's reply could not be read (${mapped.error})`);
  return mapped.value;
}

/** The comment / note / create methods, built once and spread into the Forge object. */
export function forgeWrites(deps: ForgeWritesDeps) {
  const { forge, run, withBodyFile, checkPublicText } = deps;
  /** The adapter's `run` served to the read-back seams, which take a string command. */
  const readRun: ReadBackRun = (cmd, map, extra) => run(cmd, map, extra);
  return {
    /**
     * File an issue. The fence runs before `createIssue` builds anything, so a
     * path-token body reaches neither CLI; the confirmation reads the created issue
     * back, the only read that answers for both create arms (the argv arm's reply is
     * a bare URL line, and so is the file arm's).
     *
     * The created issue's `body` is the SENT text rather than the reply's, and that
     * is what the confirmation compares: `gh issue create` and `glab issue create`
     * both answer a bare URL line, so a reply carries no description to compare, and
     * a mapper's `body: ""` is a normalisation — comparing one against the sent text
     * would compare two different things. The argv arm's body is the CLIPPED element
     * (an over-long body is posted truncated, with a note that says so, and the forge
     * keeps exactly those bytes); the file arms' is the whole checked string. A
     * created issue that answers no description at all stays an UNCONFIRMED file.
     */
    issueCreate: async (title: string, body: string, createOpts?: FileIssueOpts) => {
      // #1788 — title and body are checked before anything is written or exec'd, so
      // a refused publish touches nothing. What is sent is the CHECKED body, so the
      // bytes posted are the bytes judged. The per-forge command shape, the body's
      // route to it and the reply mapping live in `forge-issue-create.ts`, where the
      // file/argv split is written side by side with the reason for it.
      const checkedTitle = (await checkPublicText("issue title", title)).text;
      const checkedBody = (await checkPublicText("issue body", body)).text;
      if (refusePathTokenBody(checkedBody))
        throw new Error(pathTokenBodyRefusal("issue create", checkedBody));
      const created = await createIssue(
        forge,
        checkedTitle,
        checkedBody,
        createOpts?.labels ?? [],
        run,
        withBodyFile,
        // The env the GitLab create is exec'd with is the run's own, copied and
        // added to — no strip, no redirected config root (see `glabCreateEnv`).
        deps.createEnv,
      );
      // The created issue read is one call, taken once — the confirmation compares
      // against those bytes, so a second read would be a second moment the
      // description may have moved. A read the forge would not ANSWER is a skipped
      // confirmation (`confirm` names it), never a create error: an issue that
      // exists must not be reported as one that failed, because the caller's retry
      // on a create error files a DUPLICATE in public.
      const stored = await readStoredIssueBody(forge, readRun, created.number);
      await confirm(
        "issue create",
        created.body,
        () => requireStored(stored === undefined ? undefined : [stored]),
        "issue reported as filed",
        forge,
      );
      return created;
    },

    /** Replace an issue's description. */
    issueEdit: async (number: number, body: string): Promise<NormalizedIssue> => {
      const checkedBody = (await checkPublicText("issue body", body)).text;
      const posted = await postBody(deps, "issue edit", checkedBody, {
        command: (file) => cmds.issueEditCmd(forge, number, file),
        map: (stdout) => {
          if (forge === "github") return mapGhIssue(asRecord(stdout));
          return mapGlIssue(asRecord(stdout));
        },
        replyField: "description",
        readStored: async () => {
          const stored = await readStoredIssueBody(forge, readRun, number);
          return stored === undefined ? undefined : [stored];
        },
      });
      return unwritten("issue edit", posted.mapped);
    },

    /** Post a note on an issue. */
    issueComment: async (number: number, body: string): Promise<string> => {
      const checkedBody = (await checkPublicText("issue comment", body)).text;
      const posted = await postBody(deps, "issue comment", checkedBody, {
        command: (file) => cmds.issueCommentCmd(forge, number, file),
        map: (stdout) => stdout,
        replyField: "body",
        readStored: () => readStoredCommentRows(forge, readRun, "issue", number),
      });
      return unwritten("issue comment", posted.mapped);
    },

    /** Replace a PR/MR description, with the same transport and read-back guarantees as create. */
    prEdit: async (number: number, body: string): Promise<void> => {
      const checkedBody = (await checkPublicText("pull request body", body)).text;
      if (refusePathTokenBody(checkedBody))
        throw new Error(
          pathTokenBodyRefusal(
            forge === "gitlab" ? "merge request edit" : "pull request edit",
            checkedBody,
          ),
        );
      await postBody(
        deps,
        forge === "gitlab" ? "merge request edit" : "pull request edit",
        checkedBody,
        {
          command: (file) => cmds.prEditCmd(forge, number, file),
          map: (stdout) => stdout,
          replyField: "description",
          readStored: async () => {
            const stored = await readStoredPrBody(forge, readRun, number);
            return stored === undefined ? undefined : [stored];
          },
        },
      );
    },

    /**
     * Open a PR/MR. The public-text checks stay in this seam (they are the
     * adapter's publish check); the per-forge command shape and its reply mapping
     * live in `forge-pr-create.ts`, where the gh-shape/GitLab-shape difference is
     * written side by side.
     */
    prCreate: (
      title: string,
      headBranch: string,
      body: string,
      opts?: { baseBranch?: string; draft?: boolean },
    ): Promise<NormalizedPullRequest> =>
      checkPublicText("pull request title", title).then((checkedTitle) =>
        checkPublicText("pull request body", body).then((checkedBody) => {
          // Same fence as the issue create, for the same reason: the GitLab arm
          // sends the body as one `-d` argv element, so an `@path` value there is a
          // body lost upstream rather than a description anyone wrote, and the file
          // arm's temp path is exactly the text the `@` transport turns into bytes.
          if (refusePathTokenBody(checkedBody.text))
            throw new Error(
              pathTokenBodyRefusal(
                forge === "gitlab" ? "merge request create" : "pull request create",
                checkedBody.text,
              ),
            );
          return createPullRequest(
            forge,
            checkedTitle.text,
            headBranch,
            checkedBody.text,
            opts,
            run,
            withBodyFile,
            deps.createEnv,
          );
        }),
      ),
  };
}
