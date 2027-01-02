/**
 * lean/verify-roster-edited — an EDITED pre-existing test file, run as its BASE bytes.
 *
 * A build may rewrite one of the project's own existing tests. The file's BASE bytes are run against
 * the head code, per file, through the project's `verify.test` template, to distinguish a weakened
 * test from a legitimate expectation update. Bytes
 * come from `git show <baseSha>:<path>` (the object store, never the tree the run may have rewritten)
 * and stand in the file's own path only for that run; the head copy is put back before this returns,
 * so the step's clean-tree re-check never reports them as a tier's. Rules stated where judged: roster.ts.
 */
import { chmodSync, lstatSync, readFileSync, rmSync, utimesSync } from "node:fs";
import path from "node:path";
import { projectCommandEnv } from "../lean-project-env.ts";
import { verifyHostEnv } from "../work-driver-verify-cmd.ts";
import { runTestFile } from "./specify-proof.ts";
import { NO_HOOKS, writeCaptured } from "./specify-reset.ts";
import { rosterBoundedExec, rosterRoomMs, rosterRoomRefusal } from "./verify-roster-room.ts";
import type { VerifyExec } from "./verify-types.ts";

const ASSERTION_CALL =
  /\b(?:(?:assert|expect|should)[A-Za-z0-9_]*\s*(?:\(|\.|!)|(?<![\w.])(?:check|ok|equal|fail)\s*(?:\(|\.|!)|\bt\.(?:Error|Fatal)f?\(|assert\s+)/g;
const SKIP_MARKER =
  /(?:\bskip(?:If|Unless|Now|f)?|\.skip(?:If|Unless|Now|f)?\s+)\(|\b(?:xit|xtest|xdescribe)\s*\(|\.(?:only|todo)\s*\(|@pytest\.mark\.(?:skip|xfail)|@(?:Disabled|Ignore)\b|\benabled\s*=\s*false\b|#\[ignore\b|\bif\s*\(\s*false\s*\)|\bif (?:False:|false\b)/gi;
/** A comment after code on its line; a `//` inside an URL has no space before it. */
const TRAILING_COMMENT = /\s(?:\/\/|\/\*|#(?!\[ignore\b)).*$/;
/** A block comment that opens at the start of a line; one inside a string or glob does not. */
const BLOCK_COMMENT = /^[ \t]*\/\*[\s\S]*?\*\//gm;
const COMMENT_LINE = /^\s*(?:#(?!\[ignore\b)|\/\/|\/\*|\*|--)/;

/** Assertions outside comments: one that was commented out is gone. */
function countAssertions(text: string): number {
  let count = 0;
  for (const line of text.replace(BLOCK_COMMENT, "").split(/\r?\n/)) {
    if (COMMENT_LINE.test(line)) continue;
    count += line.replace(TRAILING_COMMENT, "").match(ASSERTION_CALL)?.length ?? 0;
  }
  return count;
}

/**
 * Whether the head may remove test coverage: deletion, fewer assertions, or more skip markers. A count, on
 * purpose: a red base version alone is what every wanted change of behaviour gives, so it does not hold
 * the merge (#3299). What an edited expectation now says is read by the reviewers, who get the diff.
 */
export function testWeakened(base: string, head: string | undefined): boolean {
  if (head === undefined) return true;
  const before = countAssertions(base);
  // A style this cannot count (`pytest.raises`, `t.equal`) is not known to be whole, so it is held.
  if (before === 0) return true;
  return (
    countAssertions(head) < before ||
    (head.match(SKIP_MARKER)?.length ?? 0) > (base.match(SKIP_MARKER)?.length ?? 0)
  );
}

/**
 * The pre-existing test files this run changed, deletion included.
 *
 * `git diff --name-only <base> HEAD -- <files>` names the pair that differ between the two
 * commits the record is about, intersected with the pre-existing set so a file the run ADDED is
 * not "edited" (it is the run's own contract and the roster's per-test verdicts cover it). A
 * rejection is `undefined` — "git would not answer" — never "nothing moved".
 *
 * The diff is asked WITHOUT pathspecs: a `--` list of the pre-existing files would hide a file
 * the run DELETED only if the listing still named it, and the point of asking the diff is to
 * catch the files whose bytes the run changed. Names outside the pre-existing set are dropped by
 * the intersection below, so the wider read costs nothing in the answer.
 */
export async function editedTestFiles(
  exec: VerifyExec,
  wt: string,
  baseSha: string,
  preexisting: readonly string[],
): Promise<string[] | undefined> {
  const ran = await exec("git", {
    argv: [
      ...NO_HOOKS,
      "diff",
      "--no-renames",
      "--name-only",
      "-z",
      "--end-of-options",
      baseSha,
      "HEAD",
    ],
    cwd: wt,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    env: verifyHostEnv(),
  }).catch(() => undefined);
  if (ran === undefined) return undefined;
  const changed = new Set(
    (ran.stdout ?? "")
      .split("\0")
      .map((p) => p.trim())
      .filter((p) => p !== ""),
  );
  return preexisting.filter((f) => changed.has(f));
}

/**
 * The base commit's bytes at `rel`, or `undefined` when git would not give them.
 *
 * "Would not give them" covers three answers, and none of them may come back as an empty file: a
 * rejection (the executor could not run git, or git was killed), a child that printed nothing because
 * it failed, and a blob that is empty when the commit says it is not. An empty string returned for
 * any of those is a VALID empty test file to the caller, which runs it, watches it pass, and records a
 * base version that never existed as a contract this run did not break — the green that would hide a
 * weakened test if the base bytes could not be read.
 *
 * A genuinely zero-byte blob IS acceptable, and is confirmed rather than assumed: `git cat-file -s`
 * asks the object how big it is, so an empty read is believed only when the object really is empty.
 * Any doubt about the size is answered as "no bytes", which is the fail-closed direction — the run
 * hands back rather than grading a green on a base file it could not read.
 */
async function gitShowBlob(
  exec: VerifyExec,
  repoRoot: string,
  baseSha: string,
  rel: string,
): Promise<string | undefined> {
  const ran = await exec("git", {
    argv: [...NO_HOOKS, "show", `${baseSha}:${rel}`],
    cwd: repoRoot,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    env: verifyHostEnv(),
  }).catch((err: unknown) =>
    typeof err === "object" && err !== null
      ? (err as Record<string, unknown>)
      : { message: String(err) },
  );
  // A rejection is the executor speaking, not git's "no such path", and only bytes the child really
  // printed are the base's bytes.
  if (!Object.hasOwn(ran, "stdout") || typeof ran.stdout !== "string") return undefined;
  const bytes = ran.stdout;
  if (bytes !== "") return bytes;
  // The read came back empty. Ask the object its own size before believing it: a `git show` that
  // failed for a reason the executor still reported as a success prints nothing, and nothing is not
  // the same fact as a zero-byte blob.
  const sized = await exec("git", {
    argv: [...NO_HOOKS, "cat-file", "-s", `${baseSha}:${rel}`],
    cwd: repoRoot,
    timeout: 30_000,
    maxBuffer: 64 * 1024,
    env: verifyHostEnv(),
  }).catch(() => undefined);
  const reported = (sized as { stdout?: unknown } | undefined)?.stdout;
  if (typeof reported !== "string") return undefined;
  const trimmed = reported.trim();
  // A non-numeric answer is git failing to name a size, not a size of zero.
  if (!/^\d+$/.test(trimmed)) return undefined;
  return trimmed === "0" ? "" : undefined;
}

/**
 * The base version of every edited pre-existing test file, run against the HEAD code.
 *
 * Bench cell 2: the fold edits an existing test's expectation, verify runs the EDITED copy and
 * passes, and the hidden run restores the original and fails. Each original is put AT ITS OWN
 * PATH for the run and the head copy put back after, because only that path is one `verify.test`
 * is known to run: a cargo wrapper resolves a target from it and pytest applies the directory's
 * conftest to it, so a relocated copy reads as a red the base version never had.
 *
 * `redFiles` are weakened files whose base version fails against the head code — a contract this
 * run changed, which only a review's explicit acceptance lets land; `editedFiles` are the rest.
 */
export async function runEditedBaseVersions(opts: {
  exec: VerifyExec;
  repoRoot: string;
  wt: string;
  baseSha: string;
  template: string;
  timeoutMs: number;
  /** The gate's remaining room, re-read before every base-version run. */
  remainingMs?: () => number;
  /** The direct gate's review-room policy, also re-read before every run. */
  baseLegsSkipped?: () => boolean;
  baseSkipReason?: string;
  edited: readonly string[];
}): Promise<
  { ok: true; editedFiles: string[]; redFiles: string[] } | { ok: false; reason: string }
> {
  const { exec, repoRoot, baseSha, wt, template, timeoutMs, edited } = opts;
  const bounded = rosterBoundedExec(exec, opts);
  if (edited.length === 0) return { ok: true, editedFiles: [], redFiles: [] };
  const redFiles: string[] = [];
  for (const rel of edited) {
    const beforeRead = rosterRoomRefusal(opts, timeoutMs, `read the base version of ${rel}`);
    if (beforeRead !== undefined) return { ok: false, reason: beforeRead };
    const bytes = await gitShowBlob(bounded, repoRoot, baseSha, rel);
    const afterRead = rosterRoomRefusal(opts, timeoutMs, `read the base version of ${rel}`);
    if (afterRead !== undefined) return { ok: false, reason: afterRead };
    if (bytes === undefined)
      return {
        ok: false,
        reason: `could not read the base version of ${rel} at ${baseSha.slice(0, 12)}`,
      };
    const head = headCopy(path.join(wt, rel));
    if (head === null)
      return { ok: false, reason: `the head copy of ${rel} is not a plain file to put back` };
    const weakened = testWeakened(
      bytes,
      head === undefined ? undefined : head.bytes.toString("utf8"),
    );
    const ms = rosterRoomMs(opts, timeoutMs);
    const beforeRun = rosterRoomRefusal(opts, timeoutMs, `run the base version of ${rel}`);
    if (beforeRun !== undefined) return { ok: false, reason: beforeRun };
    try {
      writeCaptured(wt, new Map([[rel, Buffer.from(bytes, "utf8")]]));
      const proof = await runTestFile(bounded, {
        wt,
        template,
        file: rel,
        // The SAME scrubbed env `runProjectSuite` gives the project's suite. A base version run that
        // inherited the driver's environment could see knobs the real tier never passes, and a
        // verdict it reached under them is not the verdict the project's runner would have reached.
        limits: { timeoutMs: ms, env: projectCommandEnv(process.env, wt) },
      });
      if (proof.kind === "infra")
        return {
          ok: false,
          reason: `the base version of ${rel} could not be judged: ${proof.detail}`,
        };
      // A deleted file is held even when its base version still passes: nothing checks it any more.
      if (weakened && (proof.kind !== "green" || head === undefined)) redFiles.push(rel);
    } catch {
      return { ok: false, reason: `could not write the base version of ${rel} for its run` };
    } finally {
      // Put back on every exit path. The mode and mtime travel with the bytes: a changed mode is a
      // dirty tree, and a bytecode cache keyed on mtime and size would otherwise serve the base
      // version to every later tier. A failed put-back is left for the step's clean-tree re-check,
      // which reads base bytes in a tracked file as a dirty tree and hands back.
      try {
        if (head === undefined) rmSync(path.join(wt, rel), { force: true });
        else {
          writeCaptured(wt, new Map([[rel, head.bytes]]));
          chmodSync(path.join(wt, rel), head.mode);
          utimesSync(path.join(wt, rel), head.atime, head.mtime);
        }
      } catch {
        // Nothing to do about it here: the re-check is the backstop.
      }
    }
  }
  return { ok: true, editedFiles: edited.filter((f) => !redFiles.includes(f)), redFiles };
}

/**
 * The head copy of a file, `undefined` when the run deleted it, `null` when it is something other
 * than a plain file — a symlink or a directory is not a copy this step may write through.
 */
function headCopy(
  abs: string,
): { bytes: Buffer; mode: number; atime: Date; mtime: Date } | undefined | null {
  try {
    const st = lstatSync(abs);
    if (!st.isFile()) return null;
    return { bytes: readFileSync(abs), mode: st.mode, atime: st.atime, mtime: st.mtime };
  } catch (err) {
    return (err as { code?: unknown }).code === "ENOENT" ? undefined : null;
  }
}
