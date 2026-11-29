/**
 * lib/lean-direct-verb-stub — the stub `pi` the PRODUCTION verb row dispatches as its model.
 *
 * `lib/lean-direct-e2e-stub.ts` serves the in-process row: its script trusts `STUB_WT`, the absolute
 * worktree path the harness passed down, because the harness also chose the issue. The row here cannot
 * do that. The run is started by a real `pi-rukas-headless work-lean` process which derives the worktree
 * path itself from its own repo root and its own issue number, so the seat resolves its own tree the way
 * a real seat does: from its `PWD`, which the production spawn sets to the worktree.
 *
 * The script answers TWO seats:
 *
 *   - the DIRECT developer, told apart by the brief's lead line, writes one source file into the tree its
 *     `PWD` names and exits 0;
 *   - any other seat (a lens or an adversarial reviewer) answers with the `agent_end` event the harness's
 *     done-detection reads, whose collapsed text the adversarial loop parses for its verdict, then waits
 *     for the stdin close that event triggers.
 *
 * Every path and byte it touches arrives through the environment the row sets, so the script names no
 * fixture path. Records are numbered by the script itself (the first free slot in its record dir), which
 * is what lets the row read the DIRECT seat's cwd and prompt out of a run that dispatched several children.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_VERDICT_TEXT, e2eAgentEndLine } from "./lean-direct-e2e-seats.ts";

/** The source file the seat writes, and the bytes it writes. */
export const STUB_SRC_REL = "src/retry.ts";
export const STUB_SRC_BYTES = "export const retry = () => 1;\n";

/** The direct brief's first sentence, which is how the stub tells the seats apart. */
export const STUB_DIRECT_LEAD = "You are the first attempt at this issue.";

/**
 * Write the stub `pi` into `dir` and return its path.
 *
 * The direct write targets `$PWD` — the tree the dispatch put the child in — and not a path the harness
 * supplied: the whole claim of the row is that the run dispatched its seat INTO the tree it had to
 * create, and a stub told where to write would answer that question for it.
 */
export function writeVerbStubPi(dir: string): string {
  const stub = join(dir, "pi-stub.sh");
  const script = [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi',
    'i=1; while [ -e "$STUB_DIR/cwd-$i.txt" ]; do i=$((i+1)); done; S=$i',
    // The kickoff prompt is one JSON RPC line on stdin; `read -r` keeps the tabs a JSON body may carry.
    "IFS= read -r KICKOFF",
    'printf "%s\\n" "$KICKOFF" > "$STUB_DIR/prompt-$S.json"',
    'printf "%s\\n" "$PWD" > "$STUB_DIR/cwd-$S.txt"',
    'printf "%s\\n" "${PI_ENSEMBLE_ROLE:-}" > "$STUB_DIR/role-$S.txt"',
    'printf "%s\\n" "${PI_ENSEMBLE_ROLE:-}" >> "$STUB_DIR/roles.txt"',
    `if printf '%s' "$KICKOFF" | grep -qF ${JSON.stringify(STUB_DIRECT_LEAD)}; then`,
    // The tree's own directory already holds the seat's source file, so `dirname` needs no mkdir; the
    // `-p` is for the honest failure — a seat given no tree says so in the record rather than losing the
    // redirect silently.
    'mkdir -p "$(dirname "$PWD/$STUB_SRC_REL")" 2>> "$STUB_DIR/child-$S.txt"',
    'printf \'%s\' "$STUB_SRC_BYTES" > "$PWD/$STUB_SRC_REL" 2>> "$STUB_DIR/child-$S.txt"',
    'git status --porcelain >> "$STUB_DIR/child-$S.txt" 2>&1',
    "exit 0",
    "fi",
    // Any other seat (a reviewer) answers with the event the harness's done-detection reads, then waits
    // for the stdin close that event triggers.
    `printf '%s\\n' ${JSON.stringify(e2eAgentEndLine(E2E_VERDICT_TEXT))}`,
    "while IFS= read -r LINE; do :; done",
    "exit 0",
    "",
  ].join("\n");
  writeFileSync(stub, script);
  chmodSync(stub, 0o755);
  return stub;
}
