/**
 * lib/lean-direct-e2e-stub — the stub `pi` the #2676 end-to-end run dispatches as its model.
 *
 * The e2e row starts a lean run through the production start path and cannot pay a model for it, so
 * the child is a real process: a `/bin/sh` script the spawn path resolves through
 * `PI_ENSEMBLE_PI_BIN`. It answers the one seat this run meets — the direct developer — by writing
 * ONE source file into the tree its cwd already names and exiting 0, after recording its prompt and
 * cwd. Every developer seat of the direct step does this: the candidates and the final decision alike. Any other seat (a reviewer) answers with the RPC line {@link e2eAgentEndLine} builds.
 *
 * Records are per dispatch, numbered by the script itself (the first free slot in its record dir, claimed
 * with `mkdir` so parallel seats never share one). That is what lets a row read each seat's cwd and prompt
 * out of a run that dispatched several children.
 */
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_VERDICT_TEXT, e2eAgentEndLine } from "./lean-direct-e2e-seats.ts";

/** The source file the direct seat writes, and the bytes it writes. */
/** The file the seat implements: unimplemented at the base, implemented by the seat. */
export const E2E_SRC_REL = "src/retry.ts";
export const E2E_SRC_UNIMPLEMENTED =
  "export const retry = () => {\n  throw new Error('not-implemented');\n};\n";
export const E2E_SRC_BYTES = "export const retry = () => 1;\n";

/** The test location the scratch project's config names, which the fold's source-only rule reads. */
export const E2E_TEST_DIR = "tests";
export const E2E_TEST_GLOB = "*.test.sh";

/**
 * Write the stub `pi` into `dir` and return its path.
 *
 * Every path and byte the stub touches arrives through the environment the dispatch sets (`STUB_DIR`
 * names where it records, `STUB_SRC_REL`/`STUB_SRC_BYTES` what the seat writes), so the script carries
 * no fixture path and cannot quietly read a directory the case did not name.
 */
export function writeStubPi(dir: string): string {
  const stub = join(dir, "pi-stub.sh");
  const script = [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi',
    // The kickoff prompt is one JSON RPC line on stdin; the child stays alive until stdin ends.
    'i=1; while ! mkdir "$STUB_DIR/slot-$i" 2>/dev/null; do i=$((i+1)); done; S=$i',
    // `read -r` with no IFS change: the default IFS strips the tabs a JSON body may carry.
    "IFS= read -r KICKOFF",
    'printf "%s\\n" "$KICKOFF" > "$STUB_DIR/prompt-$S.json"',
    'printf "%s\\n" "$PWD" > "$STUB_DIR/cwd-$S.txt"',
    'printf "%s\\n" "${PI_ENSEMBLE_ROLE:-}" > "$STUB_DIR/role-$S.txt"',
    'if [ "${PI_ENSEMBLE_ROLE:-}" = "developer" ]; then',
    // The seat writes into the tree its own PWD names, which the spawn sets to the tree it was given.
    // `mkdir -p` keeps the script honest about a tree it was not given rather than letting the
    // redirect fail silently.
    'mkdir -p "$(dirname "$PWD/$STUB_SRC_REL")"',
    // One write, and its own stderr, so a refused write is visible rather than silent.
    'printf \'%s\' "$STUB_SRC_BYTES" > "$PWD/$STUB_SRC_REL" 2> "$STUB_DIR/child-$S.txt"',
    'git status --porcelain >> "$STUB_DIR/child-$S.txt" 2>&1',
    "exit 0",
    "fi",
    // A reviewer's reply is the event the harness's done-detection reads, and whose collapsed text
    // the adversarial loop parses for its verdict. Then wait for the stdin close that event triggers.
    `printf '%s\\n' ${JSON.stringify(e2eAgentEndLine(E2E_VERDICT_TEXT))}`,
    "while IFS= read -r LINE; do :; done",
    "exit 0",
    "",
  ].join("\n");
  writeFileSync(stub, script);
  chmodSync(stub, 0o755);
  return stub;
}
