/**
 * The `fakeGit` seam of `lib/lean-seed-fixtures.ts`, split out at AGENTS.md §12's line cap.
 *
 * A PATH entry whose `git` answers ONE mainline read and forwards everything else to the real binary.
 *
 * `mainlineSha` reads refs and the base proof peels the value it read, so a case that needs the two answers to
 * DISAGREE — the field shape of a mixed-case or otherwise mangled mainline name, or a ref whose object the clone
 * has dropped — cannot get it from a real object store. The script recognises `git rev-parse --verify --quiet
 * <ref>` only, and for every other argv it `exec`s the real git, so the peel, the config read and the fixture's
 * own setup all still go through git; only the read the case named is staged.
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { trackedTempDir } from "./git-test-env.ts";

/**
 * `spec` shapes:
 *
 *   `<ref>=<sha>`   stage that ref, printing `<sha>`; an empty `<sha>` is "the ref does not resolve";
 *   `!<ref>=<sha>`  stage that ref for the FETCHED-ref read while every other ref still answers what real git
 *                   would. The base resolution reads `origin/<default>` FIRST, so a case that wants the
 *                   probe-list arm must stage exactly that read and not every read — a `<ref>=<sha>` spec keyed
 *                   on a ref the resolution no longer asks first stages nothing at all, and the fetch-successful
 *                   path then answers the real tip. The pattern is bare so it matches BOTH forms of the name: the
 *                   resolution's `rev-parse --verify --quiet <ref>` and the base proof's peel, which asks
 *                   `--quiet <ref>^{commit}`. A phantom the peel could still resolve would seed as a real commit
 *                   and the case would assert on an arm it never entered;
 *   `<any>`         no ref resolves at all;
 *   `<upper-tip>`   the real tip printed UPPERCASE — still a 40-hex-shaped name, which the peel resolves to the
 *                   LOWERCASE oid: the one case where a probe's name and the object store legitimately disagree;
 *   `<fetch-fail>`  refuse the FETCH the way an unreachable remote does (exit 128, fatal on stderr) and answer
 *                   `ls-remote` with NOTHING — the shape of a remote that is there and will not hand over the
 *                   branch. With the ls-remote arm empty, a refused fetch cannot be read back as "that branch
 *                   does not exist", which is the collapse the base resolution must not make.
 */
export function fakeGitDir(spec: string): string {
  const dir = trackedTempDir("lean-seed-git-");
  const found = spawnSync("which", ["git"], { encoding: "utf8" });
  const real = (found.stdout ?? "").trim() || "/usr/bin/git";
  let rule = "  *) :;;";
  if (spec === "<any>") {
    rule = "  *rev-parse*--verify*--quiet*) printf '' ; exit 1;;";
  } else if (spec === "<upper-tip>") {
    rule = "  *rev-parse*--verify*--quiet*) printf '%s\\n' \"$UPPER_TIP\";;";
  } else if (spec === "<fetch-fail>") {
    rule =
      "  *fetch*) printf 'fatal: could not read from remote repository\\n' >&2 ; exit 128;;\n  *ls-remote*) printf '' ; exit 0;;";
  } else if (spec.startsWith("!")) {
    rule = stageOneRef(spec.slice(1));
  } else {
    rule = stageOneRef(spec);
  }
  writeFileSync(
    path.join(dir, "git"),
    [
      "#!/bin/sh",
      'if [ "$1" = "-C" ]; then REPO="$2"; shift 2; fi',
      'ARGS="$(printf "%s " "$@")"',
      `REAL() { '${real}' -C "\${REPO:-.}" "$@"; }`,
      `UPPER_TIP="$(REAL rev-parse HEAD 2>/dev/null | tr a-z A-Z)"`,
      'case "$ARGS" in',
      rule,
      `  *) exec '${real}' "$@";;`,
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return dir;
}

/** The `case` arm that answers one `rev-parse --verify --quiet <ref>` and nothing else. */
function stageOneRef(spec: string): string {
  const eq = spec.indexOf("=");
  if (eq < 0) throw new Error(`fakeGit: ${JSON.stringify(spec)} needs a <ref>=<sha>`);
  const ref = spec.slice(0, eq);
  const sha = spec.slice(eq + 1);
  return sha === ""
    ? `  *rev-parse*--verify*--quiet*${ref}*) printf '' ; exit 1;;`
    : `  *rev-parse*--verify*--quiet*${ref}*) printf '%s\\n' '${sha}';;`;
}
