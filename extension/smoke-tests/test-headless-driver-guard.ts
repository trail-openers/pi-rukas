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
  beyondCapCommands,
  DEPTH_ROW_COUNT,
  depthRows,
  DRIVER_FLAGS,
  execWrapperRows,
  EXEC_WRAPPER_ROW_COUNT,
  flagBeforeVerbRows,
  FLAG_ROW_COUNT,
  FLAG_PASSES,
  flagSpellings,
  MAX_BODY_DEPTH,
  nestedDriverCall,
  QUOTING_GOLDEN,
  shellQuote,
} from "./lib/headless-driver-guard-depth-tables.ts";
import {
  CLI_FILE,
  CLI_PATH,
  HEADLESS_BIN,
  PASSED,
  PI_RUKAS_BIN,
  REFUSED,
} from "./lib/headless-driver-guard-tables.ts";
import { VERB_FLAGS } from "./lib/headless-driver-verb-flags.ts";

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
//     (the keys of SUBCOMMANDS — `work`, `work-lean` and `work-classic` among
//     them, #2837), so a new published verb cannot slip past it.
// ============================================================
{
  const published = [...Object.keys(SUBCOMMANDS)].sort();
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
  // 2 verbs × 15 wrappers × 7 shell/flag pairs × 2 body forms = 420, plus the
  // unquoted-payload product: 2 verbs × 4 wrappers × 6 shell/flag pairs × 3 body
  // fronts = 144. (The classic verb left the roster, so its cells left with it.)
  assert(
    generated.length === 564,
    `A6: the wrapper/body cross product generated its full cell count (got ${generated.length})`,
  );
  const cells = new Set(generated.map(([label, command]) => `${label}=${command}`));
  assert(
    cells.size === generated.length,
    `A6: no cell of the product is missing (one per verb) (${cells.size} cells / ${generated.length} rows)`,
  );
  assert(
    generated.every(([label, command]) => {
      const parts = label.split(" § ");
      // `unquoted` labels carry one extra segment: the payload front, which is not
      // a wrapper. A quoted payload is the shape a shell executes; an unquoted one
      // runs no verb and is refused as the joined reading only.
      const unquoted = parts[0] === "unquoted";
      return parts.length === (unquoted ? 4 : 3) && (unquoted || /(['"])[^'"]*\1$/.test(command));
    }),
    "A6: every generated cell is a wrapper + shell/flag + payload (quoted, or unquoted and refused as the joined reading)",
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
  // behind a `sudo`, plus the unknown-flag product: 2 verbs × 5 runners × (9
  // operand-carrying flags + the two-flag form) = 100. (The classic verb left
  // the roster, so its cells left with it.)
  assert(
    runnerRows.length === 308,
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

// ============================================================
// A8. The depth table (fix wave 2, hole 1): the cap is ONE bound, so refusal is
//     MONOTONE in nesting depth — every level up to the cap refuses, and past it
//     the command refuses at the boundary rather than being missed.
// ============================================================
{
  const rows = depthRows();
  assert(
    rows.length === DEPTH_ROW_COUNT,
    `A8: the depth table generated its full cell count (got ${rows.length}, want ${DEPTH_ROW_COUNT})`,
  );
  for (const [label, command, expect, verb] of rows) {
    const hit = headlessDriverCall(command);
    if (expect === "refuse") {
      assert(
        hit?.verb === verb,
        `A8 refuse: ${label} → refused as \`${verb}\` (got ${JSON.stringify(hit?.verb ?? null)})`,
      );
      continue;
    }
    // Past the cap the command still refuses, and the refusal still names the
    // verb the nested text carries. A PASS here is the non-monotone bug.
    assert(
      hit !== undefined && hit.verb === verb,
      `A8 beyond-cap fails closed: ${label} → refused as \`${verb}\` (got ${JSON.stringify(hit?.verb ?? null)})`,
    );
  }
  // The refusal past the cap is the predicate's own beyond-cap verdict, which is
  // what distinguishes it from an ordinary match: `isHeadlessDriverCall` agrees
  // with the predicate on every beyond-cap row.
  for (const [label, command] of beyondCapCommands()) {
    assert(
      isHeadlessDriverCall(command) === true,
      `A8 beyond-cap: ${label} is refused by the boolean form too`,
    );
  }
  // The cap is the number the docs state. A cap nobody can see is a cap nobody
  // honours, so the beyond-cap set begins exactly at cap+1.
  const nestedAt = (n: number): string => nestedDriverCall(`${HEADLESS_BIN} work 5`, n, (inner) => `bash -c ${shellQuote(inner)}`);
  assert(
    headlessDriverCall(nestedAt(MAX_BODY_DEPTH)) !== undefined,
    `A8: the innermost legal nesting (N=${MAX_BODY_DEPTH}) is refused by reading the body`,
  );
  assert(
    headlessDriverCall(nestedAt(MAX_BODY_DEPTH + 1)) !== undefined,
    `A8: one level past the cap (N=${MAX_BODY_DEPTH + 1}) is refused at the boundary`,
  );
}

// ============================================================
// A9. The generator's quoting is balanced: its N=1 and N=2 output, run through
//     the predicate's OWN tokenizer, equals the hand-written known-good rows
//     already in the refuse table. A generator that mis-quotes would produce a
//     string no shell executes, and the depth table would be policing prose.
// ============================================================
{
  const wordsOf = (command: string): string[][] => publishCommandLines(command);
  const bashStyle = (inner: string): string => `bash -c ${shellQuote(inner)}`;
  const front = `${HEADLESS_BIN} work 42`;
  for (const [n, golden] of QUOTING_GOLDEN) {
    const generated = nestedDriverCall(front, n, bashStyle);
    assert(
      JSON.stringify(wordsOf(generated)) === JSON.stringify(wordsOf(golden)),
      `A9: the generator's N=${n} output tokenizes exactly like the hand-written row (${JSON.stringify(wordsOf(generated))} vs ${JSON.stringify(wordsOf(golden))})`,
    );
    assert(
      JSON.stringify(generated) !== JSON.stringify(golden) || n === 1,
      `A9: the N=${n} comparison is a real quote-equivalence, not a string copy`,
    );
  }
  // The nested forms the depth table generates at N=2 are the SAME words the
  // hand-written nested row carries, one level deeper.
  const twoDeep = nestedDriverCall(`${HEADLESS_BIN} work 42`, 2, bashStyle);
  assert(
    headlessDriverCall(twoDeep)?.verb === "work",
    "A9: a generated two-level body is refused by the same path the hand-written row takes",
  );
  // Each style wraps with its own head, so the three styles really are three
  // reader paths rather than one path asked three times.
  const heads = ["bash", "eval", "sudo"];
  for (const style of heads) {
    const wrapped = nestedDriverCall(
      front,
      1,
      style === "bash"
        ? bashStyle
        : style === "eval"
          ? (inner) => `eval ${shellQuote(inner)}`
          : (inner) => `sudo ${inner}`,
    );
    assert(
      wrapped.startsWith(`${style} `) || wrapped.startsWith("sudo "),
      `A9: the \`${style}\` style wraps with its own head (got ${JSON.stringify(wrapped.slice(0, 20))})`,
    );
  }
}

// ============================================================
// A10. A flag before the verb does not hide the call (fix wave 2, hole 2), and
//      the CLI's own reads stay open whatever follows them.
// ============================================================
{
  const rows = flagBeforeVerbRows();
  assert(
    rows.length === FLAG_ROW_COUNT,
    `A10: the flag table generated its full cell count (got ${rows.length}, want ${FLAG_ROW_COUNT})`,
  );
  for (const [label, command, verb] of rows) {
    const hit = headlessDriverCall(command);
    assert(
      hit?.verb === verb,
      `A10 refuse: ${label} → refused as \`${verb}\` (got ${JSON.stringify(hit?.verb ?? null)} for ${JSON.stringify(command)})`,
    );
  }
  for (const [label, command] of FLAG_PASSES) {
    const hit = headlessDriverCall(command);
    assert(
      hit === undefined,
      `A10 pass: ${label} → allowed (got ${JSON.stringify(hit?.span ?? null)})`,
    );
  }
  // The flag list the table covers is the CLI's own: every flag the published
  // capability contract names for a verb is either stepped over or a boolean.
  const covered = new Set([...DRIVER_FLAGS.bools, ...DRIVER_FLAGS.values]);
  for (const [verb, spec] of Object.entries(VERB_FLAGS)) {
    for (const flag of spec) {
      assert(
        covered.has(flag),
        `A10 canary: \`${flag}\` (published for \`${verb}\`) is in the guard's flag list`,
      );
    }
  }
  // The spellings generator covers both forms of every operand-taking flag.
  const spellings = flagSpellings();
  for (const flag of DRIVER_FLAGS.values) {
    assert(
      spellings.some(([, s]) => s === `${flag} 7`) && spellings.some(([, s]) => s === `${flag}=7`),
      `A10: \`${flag}\` is tested in both its separate-operand and =-joined spellings`,
    );
  }
}

// ============================================================
// A11. A process wrapper inside a `find -exec` body (fix wave 2, hole 3).
// ============================================================
{
  const rows = execWrapperRows();
  assert(
    rows.length === EXEC_WRAPPER_ROW_COUNT,
    `A11: the -exec wrapper table generated its full cell count (got ${rows.length}, want ${EXEC_WRAPPER_ROW_COUNT})`,
  );
  for (const [label, command, verb] of rows) {
    const hit = headlessDriverCall(command);
    assert(
      hit?.verb === verb,
      `A11 refuse: ${label} → refused as \`${verb}\` (got ${JSON.stringify(hit?.verb ?? null)})`,
    );
  }
}

console.log(`\nexit ${exit}`);
process.exit(exit);
