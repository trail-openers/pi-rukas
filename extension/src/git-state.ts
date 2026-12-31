/**
 * #1015 — the harness-computed git-state line a developer/ops dispatch report
 * carries. A child can report "committed and pushed" while its worktree still
 * holds uncommitted files; this snapshot runs in the PARENT at report-build
 * time, against the dispatch cwd, and states what is actually on disk.
 *
 * Informational only: it never changes a dispatch's outcome. Every failure
 * (non-repo cwd, nested non-repo cwd, git error, 10s whole-report timeout, no
 * commits) yields "unverified (<reason>)" — never "clean". The dispatch cwd must be
 * the repository top level.
 *
 * The file list is untrusted repo content read by the PM model: it is rendered
 * behind an explicit UNTRUSTED_NAMES_MARKER, JSON-quoted, and stripped of
 * control, bidi/zero-width format and line/paragraph-separator characters.
 * Branch and ref names in the unpushed clause use the same quoting and stripping.
 */
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

export const GIT_STATE_TIMEOUT_MS = 10_000;
/** Marker that tells the PM model the names after it are untrusted repo content. */
export const UNTRUSTED_NAMES_MARKER = "(untrusted names)";
const PREFIX = "git state (at report time):";
const MAX_LISTED = 5;
const MAX_LINE_BYTES = 300;
const MAX_PATH_CHARS = 80;
// Keep the complete unpushed/upstream clause within the report budget.
const MAX_REF_BYTES = 48;

/** Runs `git <args>` in `cwd`; `signal` aborts the child when the report deadline fires. */
export type GitRunner = (args: string[], cwd: string, signal?: AbortSignal) => Promise<string>;

/** Produces the git-state line for one dispatch cwd. Never expected to reject. */
export type GitLineFor = (cwd: string | undefined) => Promise<string>;

export const runGit: GitRunner = async (args, cwd, signal) => {
  // The repo is child-writable: a `core.fsmonitor` or hook config written there must never run in the parent.
  const safe = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args];
  // No per-call timeout: the report-level AbortSignal deadline is the bound.
  const { stdout } = await execFileP("git", safe, {
    cwd,
    signal,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
};

function reasonOf(err: unknown): string {
  const e = err as {
    code?: unknown;
    stderr?: string;
    message?: string;
  };
  if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "git output too large";
  if (/not a git repository/i.test(`${e.stderr ?? ""} ${e.message ?? ""}`)) {
    return "not a git repository";
  }
  return "git error";
}

class Unverified extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** Quote untrusted repo text without allowing it to forge report lines. */
function quoteName(value: string, maxBytes = Number.POSITIVE_INFINITY): string {
  // Zl/Zp are line separators; other Unicode spaces can disguise instructions too.
  const printable = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "")
    .replace(/\p{Zs}/gu, (char) => (char === " " ? char : ""));
  const chars = Array.from(printable).slice(0, MAX_PATH_CHARS);
  let quoted = JSON.stringify(chars.join(""));
  while (Buffer.byteLength(quoted) > maxBytes && chars.length > 0) {
    chars.pop();
    quoted = JSON.stringify(chars.join(""));
  }
  return quoted;
}

/**
 * Path of a `git status --porcelain` line. Only R (rename) and C (copy) entries
 * carry `ORIG -> NEW`; any other entry's name may itself contain " -> ".
 */
function porcelainPath(line: string): string {
  const raw = line.slice(3);
  const arrow = /[RC]/.test(line.slice(0, 2)) ? raw.indexOf(" -> ") : -1;
  const path = arrow >= 0 ? raw.slice(arrow + 4) : raw;
  return quoteName(path);
}

/** A count from git must be a plain non-negative integer; anything else is unverified, never zero. */
function countOf(out: string): number {
  const text = out.trim();
  if (!/^\d+$/.test(text)) throw new Unverified("git error");
  return Number(text);
}

function outputLine(out: string): string {
  const text = out.trim();
  if (!text || /[\r\n]/.test(text)) throw new Unverified("git error");
  return text;
}

function outputLines(out: string): string[] {
  const text = out.trim();
  if (!text) return [];
  const lines = text.split("\n");
  if (lines.some((line) => !line || line.includes("\r"))) {
    throw new Unverified("git error");
  }
  return lines;
}

/** A missing ref is different from a ref probe that returned invalid output. */
async function refExists(run: GitRunner, ref: string, cwd: string): Promise<boolean> {
  try {
    const out = await run(["rev-parse", "--verify", "-q", ref], cwd);
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(out.trim())) {
      throw new Unverified("git error");
    }
    return true;
  } catch (err) {
    if (err instanceof Unverified) throw err;
    if ((err as { code?: number }).code === 1) return false;
    throw err;
  }
}

async function optionalOutput(
  run: GitRunner,
  args: string[],
  cwd: string,
): Promise<string | undefined> {
  try {
    return await run(args, cwd);
  } catch (err) {
    if ((err as { code?: number }).code === 1) return undefined;
    throw err;
  }
}

function shortRef(name: string): string {
  if (name.startsWith("refs/remotes/")) return name.slice("refs/remotes/".length);
  if (name.startsWith("refs/heads/")) return name.slice("refs/heads/".length);
  return name;
}

type UpstreamRef = { name: string; remote?: string };

/** Keep a local upstream distinct from a remote-tracking ref with the same short name. */
function upstreamFromRef(ref: string): UpstreamRef {
  if (ref.startsWith("refs/remotes/")) {
    const name = ref.slice("refs/remotes/".length);
    const slash = name.indexOf("/");
    return { name, remote: slash < 0 ? undefined : name.slice(0, slash) };
  }
  return { name: shortRef(ref) };
}

async function legacyClause(run: GitRunner, cwd: string): Promise<string> {
  const local = countOf(await run(["rev-list", "--count", "HEAD", "--not", "--remotes"], cwd));
  return local > 0 ? `no upstream, ${local} commit(s) not on any remote` : "";
}

async function unpushedClause(run: GitRunner, cwd: string): Promise<string> {
  // Start the independent probes with the report's other git calls. A named
  // branch is judged by its own remote-tracking ref, never by a different @{u}.
  const [branchOut, hasUpstream, remotesOut] = await Promise.all([
    run(["rev-parse", "--abbrev-ref", "HEAD"], cwd),
    refExists(run, "@{u}", cwd),
    run(["remote"], cwd),
  ]);
  const branch = outputLine(branchOut);
  const remotes = outputLines(remotesOut);
  if (branch === "HEAD") return legacyClause(run, cwd);

  const upstreamProbe = hasUpstream
    ? run(["rev-parse", "--symbolic-full-name", "@{u}"], cwd).then((out) =>
        upstreamFromRef(outputLine(out)),
      )
    : Promise.resolve(undefined);
  const configuredRemoteProbe = optionalOutput(
    run,
    ["config", "--get", `branch.${branch}.remote`],
    cwd,
  );
  // A deleted upstream ref must not hide the configured, different branch.
  const configuredMergeProbe = hasUpstream
    ? Promise.resolve(undefined)
    : optionalOutput(run, ["config", "--get", `branch.${branch}.merge`], cwd);
  const [resolvedUpstream, configuredOut, mergeOut] = await Promise.all([
    upstreamProbe,
    configuredRemoteProbe,
    configuredMergeProbe,
  ]);
  const configuredRemote = configuredOut === undefined ? undefined : outputLine(configuredOut);
  const configuredMerge = mergeOut === undefined ? undefined : outputLine(mergeOut);
  const mergeBranch = configuredMerge === undefined ? undefined : shortRef(configuredMerge);
  const configuredUpstream: UpstreamRef | undefined =
    mergeBranch === undefined
      ? undefined
      : configuredRemote === "."
        ? { name: mergeBranch }
        : {
            name: `${configuredRemote ?? "origin"}/${mergeBranch}`,
            remote: configuredRemote ?? "origin",
          };
  const upstream = resolvedUpstream ?? configuredUpstream;
  const upstreamRemote = upstream?.remote;
  const remote =
    configuredRemote !== undefined && configuredRemote !== "."
      ? configuredRemote
      : (upstreamRemote ?? "origin");
  const hasRemote = remotes.length > 0 || (hasUpstream && upstreamRemote !== undefined);
  if (!hasRemote) return legacyClause(run, cwd);

  const ownRef = `${remote}/${branch}`;
  const ownTrackingRef = `refs/remotes/${remote}/${branch}`;
  const hasOwnRef = await refExists(run, ownTrackingRef, cwd);
  let clause: string;
  if (hasOwnRef) {
    const ahead = countOf(await run(["rev-list", "--count", `${ownTrackingRef}..HEAD`], cwd));
    clause =
      ahead > 0
        ? `${ahead} commit(s) not on ${quoteName(ownRef, MAX_REF_BYTES)}`
        : `pushed to ${quoteName(ownRef, MAX_REF_BYTES)}`;
  } else if (upstream === undefined) {
    return legacyClause(run, cwd);
  } else {
    // With no own ref there is no remote ancestry to exclude. An all-remotes
    // count would mislabel commits pushed to another branch as present here.
    const missing = countOf(await run(["rev-list", "--count", "HEAD"], cwd));
    clause = `${missing} commit(s) not on ${quoteName(ownRef, MAX_REF_BYTES)}`;
  }
  if (upstream !== undefined && (upstream.remote !== remote || upstream.name !== ownRef)) {
    clause += `; upstream is ${quoteName(upstream.name, MAX_REF_BYTES)}, not ${quoteName(ownRef, MAX_REF_BYTES)}`;
  }
  return clause;
}

function lineFor(count: number, listed: string[], unpushed: string): string {
  const more = count - listed.length;
  const tree =
    count === 0
      ? "clean"
      : listed.length === 0
        ? `${count} uncommitted/untracked (names omitted)`
        : `${count} uncommitted/untracked ${UNTRUSTED_NAMES_MARKER}: ${listed.join(", ")}${more > 0 ? ` (+${more} more)` : ""}`;
  return `${PREFIX} ${tree}${unpushed ? `; ${unpushed}` : ""}`;
}

/**
 * Lists as many of the first MAX_LISTED paths as fit the byte budget. The count
 * and the "+N more" suffix are always kept; a line that cannot name any path says
 * "names omitted", so the result is always within MAX_LINE_BYTES.
 */
function boundedLine(entries: string[], unpushed: string): string {
  const listed: string[] = [];
  for (const entry of entries.slice(0, MAX_LISTED)) {
    const next = [...listed, porcelainPath(entry)];
    if (Buffer.byteLength(lineFor(entries.length, next, unpushed)) > MAX_LINE_BYTES) break;
    listed.push(next[next.length - 1] as string);
  }
  return lineFor(entries.length, listed, unpushed);
}

/**
 * The one git-state line for a dispatch cwd, e.g.
 *   "git state (at report time): clean"
 *   "git state (at report time): 7 uncommitted/untracked (untrusted names): \"a\", \"b\" (+5 more); 1 commit(s) not on \"origin/feature\""
 *   "git state (at report time): unverified (not a git repository)"
 */
async function reportLine(cwd: string | undefined, run: GitRunner): Promise<string> {
  if (cwd === undefined) return `${PREFIX} unverified (no cwd)`;
  try {
    // The initial probes are independent; they share the report deadline via `run`.
    // `-c core.quotepath=off` keeps non-ASCII names raw so the format-character strip sees them;
    // `--no-optional-locks` keeps the report from taking the index lock.
    // `normal` lists untracked directories as one entry: no walk of an unignored build tree.
    const headProbe = run(["rev-parse", "--verify", "-q", "HEAD"], cwd).then(
      () => undefined,
      (err: unknown) => {
        if ((err as { code?: number }).code !== 1) throw err;
        throw new Unverified("no commits");
      },
    );
    // Keep the unpushed probes in this fan-out too; a slow status or branch
    // probe must not consume the whole report deadline before they start.
    const unpushedPromise = unpushedClause(run, cwd).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const [topOut, status, , unpushedResult] = await Promise.all([
      run(["rev-parse", "--show-toplevel"], cwd),
      run(
        [
          "-c",
          "core.quotepath=off",
          "--no-optional-locks",
          "status",
          "--porcelain",
          "--untracked-files=normal",
        ],
        cwd,
      ),
      headProbe,
      unpushedPromise,
    ]);
    // A nested non-repo cwd resolves upward to the parent repo; the dispatch cwd must BE the top level.
    if (realpathSync(topOut.trim()) !== realpathSync(cwd)) {
      throw new Unverified("not repository top level");
    }
    const entries = status.split("\n").filter((l) => l.length > 0);
    if (!unpushedResult.ok) throw unpushedResult.error;
    return boundedLine(entries, unpushedResult.value);
  } catch (err) {
    const reason = err instanceof Unverified ? err.reason : reasonOf(err);
    return `${PREFIX} unverified (${reason})`;
  }
}

/**
 * #1015 — the whole report is bounded by ONE deadline (GIT_STATE_TIMEOUT_MS), not per git call:
 * a hung repo must not delay the steer by several timeouts in sequence. At the deadline the
 * shared AbortSignal kills any git child still running and every later git call is refused.
 * Never rejects.
 */
export async function gitStateLine(
  cwd: string | undefined,
  runner: GitRunner = runGit,
): Promise<string> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      ctl.abort();
      resolve(`${PREFIX} unverified (git timeout)`);
    }, GIT_STATE_TIMEOUT_MS);
  });
  const run: GitRunner = (args, dir) =>
    ctl.signal.aborted
      ? Promise.reject(new Unverified("git timeout"))
      : runner(args, dir, ctl.signal);
  try {
    return await Promise.race([reportLine(cwd, run), deadline]);
  } finally {
    clearTimeout(timer);
    // A report error can return before the other fan-out probes finish.
    ctl.abort();
  }
}
