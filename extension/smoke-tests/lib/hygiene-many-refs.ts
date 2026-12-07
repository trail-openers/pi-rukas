/**
 * lib/hygiene-many-refs.ts — the many-ref clone the ref-listing suites build (#2875).
 *
 * The paging suite's real-executor rows need a repository whose whole tag listing genuinely
 * breaches a small output bound: `git rev-list --tags` must print more than a page of rows and more
 * than the ceiling that read is handed, so the read that answers and the read that refuses differ in
 * one thing only — whether the listing was paged. That means hundreds of tags, each citing its own
 * commit.
 *
 * The history is written by `git fast-import` instead of the loop it replaces. The old shape paid
 * three git processes per tag — `add`, `commit`, `tag` — for 400 tags, so the rig's setup was the
 * most expensive thing in either suite and put seconds in front of rows about a paging loop. A
 * commit is a tree over blobs and a tag ref is a line under `refs/tags`, which is exactly the
 * vocabulary one stream speaks: the same refs, the same chain of commits, in one process.
 *
 * The chain is the load-bearing detail. Each tag must cite a DIFFERENT commit or the listing
 * collapses to the handful of rows the commits produced, and the row that counts the listing would
 * pass while the listing stayed small enough to read at once — the vacuity that row exists to
 * refuse. So each commit carries one file of its own, the tags name commits one by one, and the
 * caller counts what git lists rather than what this file intended.
 */

import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cappedGitEnv } from "./hygiene-rig-config.ts";

/** One commit of the fixture's history: its message, and the one file that makes it distinct. */
export type TaggedCommit = { subject: string; file: string; content: string };

/** The identity the fixture's commits carry: the one every git child in the rig is given. */
// fast-import writes objects and refs into the repository it was pointed at; capping git's upward
// discovery at that directory means a run aimed at a path that never became a repository fails as
// "not a git repository" instead of writing into one that merely encloses it.
const identity = (dir: string): NodeJS.ProcessEnv => cappedGitEnv(dir);

/** A `filemodify` clause with its blob's inline data immediately after it — fast-import pairs them. */
const filemodify = (path: string, content: string): string =>
  `M 100644 inline ${path}\n${dataLine(content)}`;

/**
 * A `data <n>` clause with its body.
 *
 * The length is the content's byte count and the body is then written RAW: fast-import consumes
 * exactly that many bytes, and the newline the fixture put after the content is content — a length
 * that also counted the line's own terminator would leave git reading one byte of the next clause as
 * the tail of this one, which is the shape of its `expected 'data n' command` refusal.
 */
const dataLine = (text: string): string =>
  `data ${String(Buffer.byteLength(text, "utf8"))}\n${text}`;

/**
 * Write `commits` as one linear history on `branch` in `repo`, and tag each of its commits with
 * `tag(i)`, in two `git fast-import` runs.
 *
 * The first run writes the history: each commit inherits its parent through the mark the commit
 * before it was written under, so the chain is expressed in the vocabulary the stream itself
 * defines. The second writes the tags, naming those same marks. It is a second run rather than a
 * few more clauses in the first because fast-import scopes a mark to the stream that declared it:
 * a tag in the same stream as its commit reads the mark before the commit has claimed it, and the
 * import dies on a mark it has never seen. The marks therefore travel between the two runs in a
 * marks file the first run exports and the second imports — without it the second run's `from :1`
 * names an object its own stream never declared, which is what git says and what the fixture must
 * never hear. Both paths sit inside the fixture's own isolated git view, so nothing is written
 * where a repository or another run could read it.
 *
 * `baseFiles` are the paths every commit carries. A tree inherits its parent's entries, so they are
 * written into the first commit once rather than restated in every one.
 */
export async function buildTaggedHistory(
  repo: string,
  branch: string,
  commits: readonly TaggedCommit[],
  tag: (index: number) => string,
  baseFiles: readonly TaggedCommit[] = [],
): Promise<void> {
  const stamp = `${String(Math.floor(Date.now() / 1000))} +0000`;
  const history = [`reset refs/heads/${branch}`];
  commits.forEach((commit, i) => {
    history.push(
      `commit refs/heads/${branch}`,
      // The mark goes before the author clause: fast-import reads the commit header first, and a
      // mark after the message would be read as part of the tree.
      `mark ${markOf(i)}`,
      `author t <t@example.invalid> ${stamp}`,
      `committer t <t@example.invalid> ${stamp}`,
      dataLine(commit.subject),
      // fast-import's own commit grammar puts the parents after the message, not with the headers:
      // a `from` above the `data` is read as the message's `data` clause, and the import dies
      // naming the next clause it never got.
      ...(i === 0 ? [] : [`from ${markOf(i - 1)}`]),
      ...(i === 0 ? baseFiles.map((f) => filemodify(f.file, f.content)) : []),
      filemodify(commit.file, commit.content),
    );
  });
  const marks = path.join(marksDir(), `marks-${String(process.pid)}-${String(seq++)}.txt`);
  await runFastImport(repo, history.concat(["done", ""]).join("\n"), marks);

  const refs: string[] = [];
  commits.forEach((commit, i) => {
    refs.push(
      `tag refs/tags/${tag(i)}`,
      `from ${markOf(i)}`,
      `tagger t <t@example.invalid> ${stamp}`,
      // An annotated tag, not a pointer. `rev-list --tags` lists one row per commit reachable from the
      // tag tips, so two tags citing the SAME commit collapse to a single row and the listing would come
      // out short of the bound the fixture exists to breach — hence one distinct commit per tag above.
      dataLine(`tagged ${commit.subject}`),
    );
  });
  await runFastImport(repo, refs.concat(["done", ""]).join("\n"), undefined, marks);
}

/** The stream's handle for commit `i` — the name both its child and its tag cite. */
const markOf = (i: number): string => `:${String(i + 1)}`;

/**
 * Where the two imports hand their marks over: a directory of the fixture's own, made once per
 * process. The marks describe objects this repository holds, and nothing outside a run has any
 * reason to read them.
 */
let marksDirOnce: string | undefined;
let seq = 0;
function marksDir(): string {
  if (marksDirOnce === undefined) {
    marksDirOnce = mkdtempSync(path.join(tmpdir(), "pi-ens-fast-import-"));
  }
  return marksDirOnce;
}

/**
 * Pipe the stream to `git fast-import` in `repo`, rejecting with git's own verdict.
 *
 * The stream goes in bounded chunks that honour the pipe's backpressure, and `end()` runs only once
 * the last chunk has been accepted: a git that refuses the stream has then finished dying before the
 * write is over, so what surfaces is the exit status and stderr below rather than an EPIPE from a
 * write to a pipe whose reader is gone, which would arrive on a later tick and bury the fact.
 */
function runFastImport(
  repo: string,
  stream: string,
  exportMarks?: string,
  importMarks?: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      "git",
      [
        "fast-import",
        "--quiet",
        ...(exportMarks !== undefined ? [`--export-marks=${exportMarks}`] : []),
        ...(importMarks !== undefined ? [`--import-marks=${importMarks}`] : []),
      ],
      {
        cwd: repo,
        stdio: ["pipe", "pipe", "pipe"],
        env: identity(repo),
      },
    );
    let stderr = "";
    let settled = false;
    const settle = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      fn();
    };
    child.stderr?.on("data", (d) => {
      stderr += String(d);
    });
    child.on("error", (err) =>
      settle(() =>
        reject(new Error(`git fast-import could not start: ${String(err)}`.slice(0, 200))),
      ),
    );
    child.on("close", (code) =>
      settle(() =>
        code === 0
          ? resolve()
          : reject(
              new Error(`git fast-import exited ${String(code)}: ${stderr.trim()}`.slice(0, 240)),
            ),
      ),
    );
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
