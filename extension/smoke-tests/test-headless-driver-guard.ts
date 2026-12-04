#!/usr/bin/env bun
/**
 * #2797 — no child runs the headless driver from its own shell: the PREDICATE.
 *
 * Observed 2026-12-03: a developer child ran the headless work driver for an
 * issue number from its own bash, believing an environment variable would make
 * the run safe (no such variable exists). The run completed a cycle in the main
 * worktree and posted a real handoff comment on a PUBLIC issue. Nothing in the
 * shared mode-independent child guard block refused it, and the PM prompt was
 * the only text that forbade it.
 *
 * This file is the pure-function layer: every refused spelling the issue names
 * and every pass shape (a read, a mention, prose naming the driver), the span
 * the match reports, the documented residual, and the derived verb set. The
 * registered hook, the placement canaries and the docs live in
 * `test-headless-driver-guard-registration.ts`; both files read one table
 * (`lib/headless-driver-guard-tables.ts`), so a shape asked of the predicate is
 * asked of the hook too.
 *
 * Nothing here executes the driver: the predicate is a pure function.
 */

import {
  headlessDriverCall,
  isHeadlessDriverCall,
  type HeadlessDriverCall,
} from "../src/headless-driver-command.ts";
import { SUBCOMMANDS } from "../src/headless/cli.ts";
import { publishCommandLines } from "../src/public-hygiene-command.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import {
  CLI_FILE,
  CLI_PATH,
  HEADLESS_BIN,
  PASSED,
  PI_RUKAS_BIN,
  REFUSED,
} from "./lib/headless-driver-guard-tables.ts";

// ============================================================
// A1. Refused — the driver's own fronts, one verb, every wrapper shape.
// ============================================================
for (const [label, command, verb] of REFUSED) {
  const hit: HeadlessDriverCall | undefined = headlessDriverCall(command);
  assert(
    hit?.verb === verb,
    `A refuse: ${label} → refused as \`${verb}\` (got ${JSON.stringify(hit?.verb ?? null)})`,
  );
  assert(isHeadlessDriverCall(command) === true, `A refuse (boolean form): ${label}`);
}

// ============================================================
// A2. The matched span — program word plus verb, never a path the child typed.
// ============================================================
{
  const hit = headlessDriverCall(`${HEADLESS_BIN} work 42 --json`);
  assert(hit !== undefined, "A span: the plain bin call is matched");
  assert(
    hit?.program === HEADLESS_BIN && hit?.span === `${HEADLESS_BIN} work`,
    `A span: the bin call matches the program word and verb (got ${JSON.stringify(hit?.span ?? null)})`,
  );
  // A path the child typed is not echoed: the matched program is its BASENAME.
  const qualified = headlessDriverCall(`/home/operator/private-build/bin/${HEADLESS_BIN} work 42`);
  assert(
    qualified?.span === `${HEADLESS_BIN} work` && !qualified.span.includes("private-build"),
    `A span: an absolute bin path matches by basename and echoes no path (got ${JSON.stringify(qualified?.span ?? null)})`,
  );
  const interp = headlessDriverCall(`bun /opt/secrets/${CLI_PATH} plan 42`);
  assert(
    interp?.span === `${CLI_FILE} plan` && !interp.span.includes("secrets"),
    `A span: the interpreter arm matches the entry file's basename + verb (got ${JSON.stringify(interp?.span ?? null)})`,
  );
  const runFront = headlessDriverCall(`cd /x && ${PI_RUKAS_BIN} run research 4 --json`);
  assert(
    runFront?.span === `${PI_RUKAS_BIN} run research`,
    `A span: the pi-rukas front matches program + run + verb (got ${JSON.stringify(runFront?.span ?? null)})`,
  );
  // The body arm reports a span from the DECODED text, not the quote-wrapped line.
  const body = headlessDriverCall(`bash -c '${HEADLESS_BIN} work 42'`);
  assert(
    body?.span === `${HEADLESS_BIN} work`,
    `A span: a shell body matches on the decoded text (got ${JSON.stringify(body?.span ?? null)})`,
  );
}

// ============================================================
// A3. Passes — a read, a mention, prose.
// ============================================================
for (const [label, command] of PASSED) {
  const hit = headlessDriverCall(command);
  assert(
    hit === undefined,
    `A pass: ${label} → allowed (got ${JSON.stringify(hit?.span ?? null)})`,
  );
}

// ============================================================
// A4. The documented residual: a call hidden in a script the child wrote
//     passes BY DESIGN — the predicate reads command strings, never files.
// ============================================================
{
  const hidden = [`echo '${HEADLESS_BIN} work 42' > /tmp/2797/go.sh`, "sh /tmp/2797/go.sh"].join(
    " && ",
  );
  assert(
    headlessDriverCall(hidden) === undefined,
    "A residual: a driver call hidden in a script file the child wrote passes by design",
  );
}

// ============================================================
// A5. The verb set is DERIVED: the guard's set equals the published verbs
//     (SUBCOMMANDS + work), so a new published verb cannot slip past it.
// ============================================================
{
  const published = [...Object.keys(SUBCOMMANDS), "work"].sort();
  const covered = [...new Set(REFUSED.map((r) => r[2]))].sort();
  assert(
    JSON.stringify(covered) === JSON.stringify(published),
    `A canary: the refuse table covers exactly the published verbs (published ${JSON.stringify(published)}, covered ${JSON.stringify(covered)})`,
  );
  for (const verb of published) {
    const hit = headlessDriverCall(`${HEADLESS_BIN} ${verb}`);
    assert(
      hit?.verb === verb,
      `A canary: \`${verb}\` is refused by the predicate (${verb} → ${JSON.stringify(hit?.verb ?? null)})`,
    );
  }
}

// ============================================================
// A6. The generated cross product is the size the tables file claims — a row
//     generator that quietly produced nothing would leave hole 1 unpoliced.
// ============================================================
{
  const generated = REFUSED.filter(([label]) => label.includes(" § "));
  // 2 verbs × 15 wrappers × 7 shell/flag pairs × 2 body forms = 420.
  assert(
    generated.length === 420,
    `A6: the wrapper/body cross product generated its full cell count (got ${generated.length})`,
  );
  const cells = new Set(generated.map(([label, command]) => `${label}=${command}`));
  assert(
    cells.size === generated.length,
    `A6: no cell of the product is missing (one per verb) (${cells.size} cells / ${generated.length} rows)`,
  );
  assert(
    generated.every(
      ([label, command]) => label.split(" § ").length === 3 && /(['"])[^'"]*\1$/.test(command),
    ),
    "A6: every generated cell is a wrapper + shell/flag + quoted payload (the only spelling a shell executes)",
  );
  // The sibling walker owns the wrapper list the generator draws on: a wrapper
  // the strip rule does not know would put an unstrippable shape in the table.
  const strippedBy = (prefix: string): boolean =>
    publishCommandLines(`${prefix} true`).some((argv) => argv[0] === "true");
  for (const wrapper of [
    "sudo",
    "env",
    "env A=1",
    "timeout 5",
    "gtimeout 5",
    "nohup",
    "exec",
    "command",
    "builtin",
    "time",
    "doas",
    "ionice",
    "stdbuf",
    "watch",
    "xargs",
  ]) {
    assert(
      strippedBy(wrapper),
      `A6: \`${wrapper}\` is a wrapper the shared walker strips (it may enter the cross product)`,
    );
  }
  // The shapes the walker does NOT strip are the documented residual, not a
  // silent gap: a single-word payload handed to `watch`/`xargs` passes because
  // the segmenter never re-splits it, exactly as the memory-write guard's own
  // `watch 'vipune delete 1'` row records for the sibling.
  assert(
    headlessDriverCall(`watch '${HEADLESS_BIN} work 5'`) === undefined,
    "A6 residual: a single-word payload held by watch passes (the walker keeps it as one opaque word)",
  );
}

// ============================================================
// A7. The generated runner/flag cross product (hole 2): its full cell count,
//     and the rule that a read stays open whatever precedes the entry file.
// ============================================================
{
  const runnerRows = REFUSED.filter(
    ([label]) => label.includes(" ‖ ") || label.includes(" ∥ "),
  );
  // 2 verbs × 26 runner spellings × 3 entry spellings = 156, plus the same 52
  // behind a `sudo`.
  assert(
    runnerRows.length === 208,
    `A7: the runner/flag cross product generated its full cell count (got ${runnerRows.length})`,
  );
  const runnerCells = new Set(runnerRows.map(([label, command]) => `${label}=${command}`));
  assert(
    runnerCells.size === runnerRows.length,
    `A7: no cell of the runner product is missing (${runnerCells.size} cells / ${runnerRows.length} rows)`,
  );
  assert(
    runnerRows.every(([label, command, verb]) => {
      if (!label.includes(" ‖ ") && !label.includes(" ∥ ")) return false;
      return command.endsWith(` ${verb} 5`) || command.endsWith(` ${verb} 4`) || command.endsWith(` ${verb}`);
    }),
    "A7: every runner cell carries its verb as a word after the entry file",
  );
  // driver verb must all pass, which is what keeps the guard from refusing the
  // project's own verify commands.
  for (const prefix of [
    "bun run",
    "bun x",
    "npx",
    "npx --yes tsx",
    "node --import tsx",
    "node -r ts-node/register",
    "deno run --allow-all",
    "ts-node -T",
  ]) {
    for (const read of [`${prefix} ${CLI_PATH} --capabilities`, `${prefix} ${CLI_PATH} --help`, prefix + " " + CLI_PATH]) {
      assert(
        headlessDriverCall(read) === undefined,
        `A7 read: \`${read}\` starts no driver (the step-over must not swallow a read into a verb)`,
      );
    }
  }
  // An entry path that is not under a `headless/` parent is not the driver entry,
  // whatever runner spelling stands in front of it.
  assert(
    headlessDriverCall(`bun run extension/src/other/${CLI_FILE} work 5`) === undefined,
    "A7: a cli.ts outside a headless/ parent is not the entry (no over-refusal of any cli.ts)",
  );
  // The project's own verify commands, which run under `bun run` and must never
  // be refused.
  for (const read of ["bun run smoke-tests/test-headless-inputs.ts", "bun run check", "bun run build"]) {
    assert(headlessDriverCall(read) === undefined, `A7 read: \`${read}\` is allowed`);
  }
}

console.log(`\nexit ${exit}`);
process.exit(exit);
