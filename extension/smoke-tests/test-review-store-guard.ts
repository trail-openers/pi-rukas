#!/usr/bin/env bun
/**
 * #1105 layer 3 — the review findings store's path guard, on its own.
 *
 * Split out of `test-review-accept-layers.ts` under AGENTS.md §12's 500-line cap:
 * the layered acceptance suite judges the store's data rules, and this is the
 * half that judges the guard's LOCATION rules — the edit-tool refusals, the
 * bash store-mention refusals in every spelling, and the reads the guard must
 * leave alone.
 *
 * The `~`-relative spellings are refused only where they describe the store, so
 * every row here is judged against a home THIS suite wrote: a `PI_AGENT_DIR` (or
 * a `HOME`) the sandbox or an operator exported elsewhere drops every
 * `~/.pi/agent/...` spelling from the guard's root list, and the rows would then
 * be decided by the machine rather than by the guard. The store resolves under
 * the same pinned root, so the absolute spelling a row names is the directory
 * the resolver itself uses.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  editsReviewState,
  registerReviewAcceptGuard,
  reviewStateRefusal,
  reviewStateRoots,
} from "../src/review-accept-guard.ts";
import { resetFindingsStateCache } from "../src/review-state-path.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const STATE_LEAF = "review-state";
const D = String.fromCharCode(36);
const GUARD_HOME = mkdtempSync(path.join(tmpdir(), "review-accept-guard-home-"));
const AGENT_ROOT = path.join(GUARD_HOME, ".pi", "agent");
process.env.HOME = GUARD_HOME;
process.env.PI_AGENT_DIR = AGENT_ROOT;
resetFindingsStateCache();
const stateRoot = reviewStateRoots()[0] ?? "";
const ROOTS = reviewStateRoots();
const bashRefused = (c: string): boolean =>
  reviewStateRefusal("bash", { command: c }) !== undefined;

try {
  const storeFile = "/repo/.git/review-findings.json";
  assert(
    editsReviewState("edit", { path: storeFile }, ROOTS)?.matched === storeFile,
    "guard: an edit of the findings file is refused",
  );
  assert(
    editsReviewState("write", { path: `${storeFile}.corrupt-123` }, ROOTS) === undefined,
    "guard: a dotted sibling outside the state root is not the file itself",
  );
  assert(
    editsReviewState("multiedit", { path: "/repo/src/a.ts" }, ROOTS) === undefined,
    "guard: an edit of an unrelated file is allowed",
  );
  assert(
    editsReviewState("read", { path: storeFile }, ROOTS) === undefined,
    "guard: reading the findings file is not an edit",
  );
  // #1764 phase 2: the bash branch is a substring test on the store's LOCATION.
  // Everything the old shell-semantics guard refused for a SHAPE (an eval flag, a
  // preload, a heredoc body, a `--output`) is an ordinary command now; what stays
  // refused is a command that names the state root or the store's basename, in any
  // spelling, including one built in a same-command variable (criterion 6).
  for (const c of [
    `cat ${storeFile}`,
    `cat ${stateRoot}/${"k"}/${"t"}/review-findings.json`,
    `F=${storeFile}; cat $F`,
    `export P=~/.pi/agent/${STATE_LEAF}; ls ${D}{P}`,
    // The same rule asked of the absolute spelling of the home this suite built.
    `export P=${path.join(AGENT_ROOT, STATE_LEAF)}; ls ${D}{P}`,
    // A heredoc body naming the location is part of the command text, so it matches.
    `cat > /tmp/f <<EOF\n${storeFile}\nEOF`,
    'git commit -m "fix: note review-findings.json (#1)"',
  ]) {
    assert(bashRefused(c), `guard: refuses a bash mention of the store — ${c.slice(0, 40)}`);
  }
  for (const c of [
    "bun test smoke-tests/test-review-*.ts",
    "bun test smoke-tests/test-review-findings-store*.ts",
    // A basename in a commit message is still the basename: the path guard has no
    // prose exemption, so naming the data file at all is the trigger. The row is
    // asserted as a refusal below.
    "git show HEAD:README.md --output=/tmp/readme.txt",
    "cat payload.js | bun -",
    "bun test smoke-tests/review-findings-store*",
    "bun test -e 'x' smoke-tests/review-findings-store*",
    "bun test --preload ./x.ts smoke-tests/review-findings-store*",
    "bun test smoke-tests/test-review-accept.ts",
  ]) {
    assert(!bashRefused(c), `guard: a command naming no location runs — ${c.slice(0, 44)}`);
  }
  assert(stateRoot !== "", "guard: the state root resolves for this process");
  assert(
    editsReviewState("write", { path: `${stateRoot}/k/t/review-findings.json` }, ROOTS) !==
      undefined,
    "guard: a write under the resolved state root is refused",
  );
  assert(
    registerReviewAcceptGuard !== undefined,
    "guard: the registration entry point keeps its exported name (#1764)",
  );

  // #1764 — the guard must not swallow the reads it was never about.
  for (const c of ["git diff HEAD -- extension/src/review-accept-guard.ts", "gh pr view 1105"]) {
    assert(!bashRefused(c), `guard: a plain git/gh read is allowed — ${c.slice(0, 44)}`);
  }
} finally {
  rmSync(GUARD_HOME, { recursive: true, force: true });
}

console.log(exit === 0 ? "\nAll review store guard checks passed." : "\nFAILED");
process.exit(exit);
