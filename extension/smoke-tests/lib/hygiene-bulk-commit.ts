/**
 * lib/hygiene-bulk-commit.ts — the range suites' bulk fixture, written by one git process (#2875).
 *
 * A range row's cost was its fixture's cost: a bulk commit was a write per file plus `git add` and
 * `git commit`, and three of them per suite sat in front of rows whose subject was a chunked read.
 * The bytes the rows judge are git's patch text, and a commit is a tree over blobs — so the fixture
 * asks `git fast-import` for the tree directly, in one process, and skips the working tree and the
 * index nothing in a range row reads.
 *
 * What the rows see is unchanged: the same paths, the same content, the same parent, the same
 * branch, and an author and committer stamp carrying the rig's own configured identity. Only the
 * process that wrote them differs.
 *
 * Lives in its own module because three suites share it and the rig is at the size cap.
 */

import { spawn } from "node:child_process";
import { gitTestEnv } from "./git-test-env.ts";
import { RIG_GIT_TIMEOUT_MS } from "./hygiene-rig-git.ts";

/** One file of a bulk commit: its path and its whole content. */
export type BulkFile = [path: string, content: string];

/** Commit `files` onto `branch` in `repo` as ONE commit, through one `git fast-import`. */
export async function bulkCommitFiles(
  repo: string,
  branch: string,
  files: readonly BulkFile[],
  message: string,
): Promise<void> {
  const ident = await fixtureIdentity(repo);
  const head = await resolveRef(repo, `refs/heads/${branch}`);
  const stamp = `${String(Math.floor(Date.now() / 1000))} +0000`;
  const stream = [
    `commit refs/heads/${branch}`,
    // The name, not the quoted form: fast-import reads a ref name literally, and a quoted one
    // lands under a name that begins with a quote character — a ref no `git log` resolves.
    `author ${ident.name} <${ident.email}> ${stamp}`,
    // fast-import, unlike `git commit`, takes no identity from the environment, so the clauses
    // are required. The identity is the rig's own — read from its clone's config — because a
    // commit stamped with something else is a fixture the rows no longer recognise.
    `committer ${ident.name} <${ident.email}> ${stamp}`,
    `data ${String(Buffer.byteLength(message, "utf8"))}`,
    message,
    // The previous tip, and it belongs AFTER the message: fast-import reads the commit's `data`
    // first and then the tree, so a `from` above the message is read as the message itself.
    ...(head === undefined ? [] : [`from ${head}`]),
  ]
    .concat(files.map(filemodify))
    .concat(["done", ""])
    .join("\n");
  await runFastImport(repo, stream);
}

/**
 * One `filemodify` clause and the data of its blob. fast-import pairs an `M … inline` clause with
 * the `data` clause immediately after it, so a blob written earlier in the stream is not this
 * file's data.
 */
const filemodify = ([file, content]: BulkFile): string =>
  `M 100644 inline ${file}\ndata ${String(Buffer.byteLength(content, "utf8"))}\n${content}`;

/** The sha `ref` points at in `repo`, or undefined where nothing does. */
function resolveRef(repo: string, ref: string): Promise<string | undefined> {
  return readConfig(repo, ["rev-parse", "--verify", "-q", ref], "");
}

/**
 * One value out of git in `repo`, with the fixture's isolated view, and `fallback` where git has
 * nothing to say. Both the ref read and the identity read are questions about a tree the fixture
 * owns, so a failure to answer is an ordinary answer and not a crash: a repo with no commits
 * genuinely has no tip to name as the parent.
 */
function readConfig(repo: string, argv: readonly string[], fallback: string): Promise<string> {
  return new Promise((resolve) => {
    const child = spawn("git", [...argv], {
      cwd: repo,
      stdio: ["ignore", "pipe", "ignore"],
      env: gitTestEnv() as NodeJS.ProcessEnv,
    });
    let stdout = "";
    child.stdout?.on("data", (d) => {
      stdout += String(d);
    });
    child.on("error", () => resolve(fallback));
    child.on("close", (code) =>
      resolve(code === 0 && stdout.trim() !== "" ? stdout.trim() : fallback),
    );
  });
}

/**
 * The rig's clone's own `user.name`/`user.email` — what `git commit` stamped on these commits
 * before the import replaced it.
 */
async function fixtureIdentity(repo: string): Promise<{ name: string; email: string }> {
  const name = await readConfig(repo, ["config", "--get", "user.name"], "tester");
  const email = await readConfig(repo, ["config", "--get", "user.email"], "t@example.invalid");
  return { name, email };
}

/**
 * Write the stream to `git fast-import` in `repo`, and reject with git's own verdict.
 *
 * The stream goes in bounded chunks that honour the pipe's backpressure, and `end()` runs only once
 * the last chunk has been accepted. A git that refuses the stream then has finished dying before the
 * write is over, so the failure the rig's rows read is the exit status and stderr below — not an
 * EPIPE from a write to a pipe whose reader is already gone, which would arrive on a later tick and
 * bury the fact that says what was wrong.
 */
function runFastImport(repo: string, stream: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("git", ["fast-import", "--quiet"], {
      cwd: repo,
      stdio: ["pipe", "pipe", "pipe"],
      env: gitTestEnv() as NodeJS.ProcessEnv,
    });
    let stderr = "";
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };
    const timer = setTimeout(
      () =>
        settle(() => {
          child.kill("SIGKILL");
          reject(
            new Error(`git fast-import did not finish within ${String(RIG_GIT_TIMEOUT_MS)} ms`),
          );
        }),
      RIG_GIT_TIMEOUT_MS,
    );
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", (err) =>
      settle(() => {
        clearTimeout(timer);
        reject(new Error(`git fast-import could not start: ${String(err)}`.slice(0, 200)));
      }),
    );
    child.on("close", (code) =>
      settle(() => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else
          reject(
            new Error(`git fast-import exited ${String(code)}: ${stderr.trim()}`.slice(0, 240)),
          );
      }),
    );
    // A git that dies mid-write raises EPIPE on the write; the exit status carries the fact, so the
    // error is recorded and the verdict stays with the close handler above.
    child.stdin?.on("error", (err) => {
      stderr += `stdin: ${String(err)}\n`;
    });
    const chunk = 1 << 20;
    const write = (at: number): void => {
      if (at >= stream.length) {
        child.stdin?.end();
        return;
      }
      const ok = child.stdin?.write(stream.slice(at, at + chunk));
      if (ok === false) child.stdin?.once("drain", () => write(at + chunk));
      else write(at + chunk);
    };
    write(0);
  });
}
