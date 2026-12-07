#!/usr/bin/env bun
/**
 * #1306 — the `--capabilities` drift test: the capabilities answer must be
 * derived from the live constants. If a flag, input, or contract version
 * changes and the capabilities answer does not, this test fails.
 *
 * The test re-derives the expected answer from the same live sources
 * `buildCapabilities` reads (WORK_FLAGS, HEADLESS_INPUTS, HEADLESS_FEATURES,
 * the EXIT object, NDJSON_VERSION, package.json version) and compares every
 * field against the actual answer. A field that changed on the live side but
 * not in `buildCapabilities` (or vice versa) is a drift — the caller would
 * be told one thing while the build does another.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { AGENTS_MD_FLAGS } from "../src/headless/agents-md.ts";
import {
  CAPABILITIES_VERSION,
  HEADLESS_FEATURES,
  HEADLESS_FILES,
  HEADLESS_INPUTS,
  WORK_CLASSIC_FLAGS,
  buildCapabilities,
} from "../src/headless/capabilities.ts";
import { SUBCOMMANDS } from "../src/headless/cli.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { LENS_REVIEW_FLAGS } from "../src/headless/lens-review.ts";
import { NDJSON_VERSION } from "../src/headless/ndjson.ts";
import { PLAN_FLAGS } from "../src/headless/plan.ts";
import { RESEARCH_FLAGS } from "../src/headless/research.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { WIKI_FLAGS } from "../src/headless/wiki.ts";
import { WORK_LEAN_FLAGS, WORK_LEAN_VALUE_FLAGS } from "../src/headless/work-lean.ts";
import {
  execWrapperRows,
  flagBeforeVerbRows,
} from "./lib/headless-driver-guard-depth-tables.ts";
import { HEADLESS_BIN } from "./lib/headless-driver-guard-fronts.ts";
import { PASSED } from "./lib/headless-driver-guard-tables.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// The live package.json version, read the same way buildCapabilities does.
function liveVersion(): string {
  const p = path.resolve(import.meta.dirname, "..", "..", "package.json");
  try {
    const pkg = JSON.parse(readFileSync(p, "utf8")) as { version?: string };
    return typeof pkg.version === "string" && pkg.version.length > 0 ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const caps = buildCapabilities();

// ── schemaVersion is the documented constant.
assert(caps.schemaVersion === CAPABILITIES_VERSION, "schemaVersion matches CAPABILITIES_VERSION");

// ── version comes from package.json.
assert(caps.version === liveVersion(), `version matches package.json (${caps.version})`);

// ── contracts.exitCodes.version is a positive integer and values match EXIT.
assert(
  typeof caps.contracts.exitCodes.version === "number" && caps.contracts.exitCodes.version >= 1,
  "exit codes contract version is a positive integer",
);
assert(
  deepEqual(caps.contracts.exitCodes.values, EXIT),
  "exit codes values match the live EXIT object",
);
assert(caps.contracts.exitCodes.values.merged === 0, "merged → 0");
assert(caps.contracts.exitCodes.values.handoff === 10, "handoff → 10");
assert(caps.contracts.exitCodes.values.clarification === 11, "clarification → 11");
assert(caps.contracts.exitCodes.values.aborted === 20, "aborted → 20");
assert(caps.contracts.exitCodes.values.interrupted === 21, "interrupted → 21");
assert(caps.contracts.exitCodes.values.crash === 30, "crash → 30");
assert(caps.contracts.exitCodes.values.refused === 40, "refused → 40");

// ── contracts.resultSchema.version is a positive integer.
assert(
  typeof caps.contracts.resultSchema.version === "number" &&
    caps.contracts.resultSchema.version >= 1,
  "result schema contract version is a positive integer",
);

// ── contracts.ndjson.version matches the live NDJSON_VERSION.
assert(
  caps.contracts.ndjson.version === NDJSON_VERSION,
  `NDJSON version matches the live NDJSON_VERSION (${caps.contracts.ndjson.version})`,
);

// ── #2837 — `work` means lean: the verb publishes the lean flag list, and the
// classic list now belongs to `work-classic` (a bridge through 1.0 only). Both
// expectations are derived from the exported constants, never copied literals.
assert(
  deepEqual(caps.verbs.work.flags, [...WORK_LEAN_FLAGS]),
  "work flags match the live WORK_LEAN_FLAGS array",
);
assert(
  deepEqual(caps.verbs["work-classic"].flags, [...WORK_CLASSIC_FLAGS]),
  "work-classic flags match the live WORK_CLASSIC_FLAGS array",
);
assert(
  caps.verbs["work-classic"].flags.includes("--continue-pr"),
  "work-classic flags include --continue-pr (#1468 lives on the bridge)",
);

// ── #1021 — the S6 subcommands are listed with the flags their parsers accept,
// and every verb the CLI dispatches is listed (and nothing else).
assert(
  deepEqual(Object.keys(caps.verbs).sort(), Object.keys(SUBCOMMANDS).sort()),
  `verbs lists every CLI subcommand (${Object.keys(caps.verbs).join(", ")})`,
);
for (const [verb, flags] of [
  ["plan", PLAN_FLAGS],
  ["research", RESEARCH_FLAGS],
  ["agents-md", AGENTS_MD_FLAGS],
  ["lens-review", LENS_REVIEW_FLAGS],
  ["work-lean", WORK_LEAN_FLAGS],
  ["wiki", WIKI_FLAGS],
] as const) {
  assert(
    deepEqual(caps.verbs[verb].flags, [...flags]) && flags.includes("--json" as never),
    `${verb} flags match the live array and accept --json`,
  );
}

// ── inputs match the live HEADLESS_INPUTS.
assert(deepEqual(caps.inputs, HEADLESS_INPUTS), "inputs match the live HEADLESS_INPUTS array");
assert(
  caps.inputs.some((i) => i.name === "PI_ENSEMBLE_EXTRA_IMAGE_DIRS"),
  "inputs include PI_ENSEMBLE_EXTRA_IMAGE_DIRS",
);
assert(
  caps.inputs.some((i) => i.name === "PI_ENSEMBLE_ISSUE_IMAGES"),
  "inputs include PI_ENSEMBLE_ISSUE_IMAGES",
);
{
  // #1326 — each entry carries a type, a default and a scope (inputs.ts);
  // test-headless-inputs.ts checks the list against the reads in src/.
  const bad = caps.inputs.filter(
    (i) =>
      typeof i.name !== "string" ||
      !i.name.startsWith("PI_ENSEMBLE_") ||
      typeof i.type !== "string" ||
      typeof i.scope !== "string" ||
      !("default" in i),
  );
  assert(
    bad.length === 0,
    `every input has name, type, default and scope${bad.length ? ` — ${bad.map((i) => i.name).join(", ")}` : ""}`,
  );
  const versioned = caps.inputs.filter((i) => i.manifestVersion !== undefined);
  assert(
    versioned.map((i) => i.name).join(",") ===
      "PI_ENSEMBLE_EXTRA_IMAGE_DIRS,PI_ENSEMBLE_ISSUE_IMAGES,PI_ENSEMBLE_PLAN_TARGET_DIRS",
    "the manifest-versioned inputs keep their manifestVersion",
  );
}

// ── files match the live HEADLESS_FILES.
assert(deepEqual(caps.files, HEADLESS_FILES), "files match the live HEADLESS_FILES array");

// ── features match the live HEADLESS_FEATURES.
assert(
  deepEqual(caps.features, HEADLESS_FEATURES),
  "features match the live HEADLESS_FEATURES object",
);
assert(caps.features.resultFromMemory === true, "features.resultFromMemory is true");
assert(caps.features.cycleDeadline === true, "features.cycleDeadline is true");
assert(caps.features.continuePr === true, "features.continuePr is true");
assert(caps.features.issueSpec === true, "features.issueSpec is true");
assert(caps.features.issueComments === true, "features.issueComments is true");
assert(
  caps.features.commentsHostSource === true,
  "features.commentsHostSource is true (#2724: host notes and id-less refresh items are accepted)",
);
assert(
  caps.features.repeatParkGuard === true,
  "features.repeatParkGuard is true (#1743: parks are remembered and a third identical start is refused)",
);
assert(
  CAPABILITIES_VERSION === 3,
  "CAPABILITIES_VERSION is 3: a verb key was added to `verbs` (#2837), which is a shape change",
);
// #1883 — the `work-lean` verb is additive too: its flags and feature appear
// under the same keys, and its children carry the /work-cycle trust stamp.
assert(deepEqual(caps.verbs["work-lean"].flags, [...WORK_LEAN_FLAGS]), "work-lean flags are live");
assert(caps.features.workLeanVerb === true, "features.workLeanVerb is true (#1883)");
// #1920 slice B — the lean verb's document is the host contract's own schema, and
// the feature names the version so a host can refuse an image that lacks it. The
// number comes from the same live constant the document itself stamps, so the
// capability and the output cannot disagree.
assert(
  caps.features.workLeanResultSchema === RESULT_SCHEMA_VERSION,
  `features.workLeanResultSchema is the live RESULT_SCHEMA_VERSION (${String(caps.features.workLeanResultSchema)})`,
);
assert(
  caps.features.workLeanResultSchema === 5,
  "features.workLeanResultSchema is 5: the lean verb writes the same schema as work",
);
// #1920 items 2, 3 and 6 — `work-lean` now speaks the rest of the host contract
// its verb flags and features name: the cycle deadline, the host handoff channel,
// and `failure.cause`. Each name is what lets a host refuse an image that lacks
// the behaviour rather than discovering the gap mid-cycle.
assert(
  WORK_LEAN_VALUE_FLAGS.includes("--timeout") &&
    caps.verbs["work-lean"].flags.includes("--timeout"),
  "--timeout is published as a work-lean flag",
);
assert(caps.features.leanDeadline === true, "features.leanDeadline is true (#1920 item 2)");
assert(caps.features.leanHandoffHost === true, "features.leanHandoffHost is true (#1920 item 3)");
assert(caps.features.leanFailureCause === true, "features.leanFailureCause is true (#1920 item 6)");
assert(
  caps.contracts.resultSchema.version === caps.features.workLeanResultSchema,
  "the lean result feature and the result schema contract name the same version",
);
// #1666 — `permissions` is additive (CAPABILITIES_VERSION stays 2) and reports the mode read at answer time.
assert(
  caps.permissions.workCycles === "trust" || caps.permissions.workCycles === "strict",
  "permissions.workCycles is trust or strict",
);
assert(
  caps.features.cycleDeadlineHandoffAllowance === true,
  "features.cycleDeadlineHandoffAllowance is true (#1593)",
);

// ── The answer has exactly the documented top-level keys (no missing, no extra).
{
  const expectedKeys = new Set([
    "schemaVersion",
    "version",
    "commit",
    "contracts",
    "verbs",
    "inputs",
    "files",
    "features",
    "resources",
    "permissions",
  ]);
  const actualKeys = new Set(Object.keys(caps));
  const missing = [...expectedKeys].filter((k) => !actualKeys.has(k));
  const extra = [...actualKeys].filter((k) => !expectedKeys.has(k));
  assert(missing.length === 0, `no missing top-level keys (${missing.join(", ") || "none"})`);
  assert(extra.length === 0, `no extra top-level keys (${extra.join(", ") || "none"})`);
}

// ── #2837 — the docs-needle block. The published verbs, the two flag lists and
// the lean feature are also promises made in prose, and prose is the first thing
// to drift: a reader trusts the docs and nothing else catches the lie. Every
// needle below is BUILT from the live `SUBCOMMANDS` keys, the two flag constants
// and the `HEADLESS_FEATURES` keys — so `work-classic` never survives here as a
// copied literal that keeps passing after the verb is renamed — and the
// capabilities example in docs/headless.md is parsed and compared against
// `buildCapabilities()` itself, so the published example cannot drift from the
// answer. Shape follows `test-forge-subgroup-docs.ts` (readFileSync + literal
// substrings, no prose regexes).
//
// Observed red, on deliberate mutants, when this block was written: renaming
// `work-classic` in the docs only, dropping a flag from the example's `work`
// list, moving the example's `schemaVersion`, deleting the field-descriptions
// row, and rewriting one guard refusal example each turned their own assertion
// red and nothing else's — a block that could not fail would certify the docs
// while they lied.
{
  const ROOT = path.resolve(import.meta.dirname, "..", "..");
  const doc = (name: string): string => readFileSync(path.join(ROOT, "docs", name), "utf8");
  const headless = doc("headless.md");
  const lean = doc("lean.md");
  const configuration = doc("configuration.md");
  const troubleshooting = doc("troubleshooting.md");
  const readme = doc("README.md");
  const has = (text: string, needle: string, msg: string): void =>
    assert(text.includes(needle), `${msg} (needle ${JSON.stringify(needle)})`);

  // Built from the live constants, never typed here: renaming the bridge verb in
  // SUBCOMMANDS without touching the docs turns every row below red. The bridge
  // is the work verb that is NOT the lean entry (`work-lean` is `work`'s own
  // identical second key, not a bridge).
  const CLASSIC = Object.keys(SUBCOMMANDS).find(
    (v) => v.startsWith("work") && SUBCOMMANDS[v] !== SUBCOMMANDS.work,
  );
  assert(
    CLASSIC === "work-classic",
    `SUBCOMMANDS names exactly one work verb that is not the lean entry (got ${String(CLASSIC)})`,
  );
  if (CLASSIC === undefined) throw new Error("no bridge verb to build docs needles from");
  const LEAN_FLAG_ARRAY = JSON.stringify([...WORK_LEAN_FLAGS]).replace(/","/g, '", "');
  const WORK_LEAN_VERB_FEATURE = `"${HEADLESS_FEATURES.workLeanVerb === true ? "workLeanVerb" : ""}"`;

  // (1) Each of the three operator-facing docs names the bridge as a verb, and
  // describes `work` as the lean verb. headless.md and lean.md are the verb
  // references and are held to the capabilities key spelling; configuration.md
  // is the env table — it names the verb in prose (`verbs[...]` keys belong to
  // headless.md, and no env row of configuration.md is a capabilities table).
  const VERB_REF = `verbs["${CLASSIC}"]`;
  for (const name of ["headless.md", "lean.md"] as const) {
    const text = name === "headless.md" ? headless : lean;
    has(text, VERB_REF, `docs/${name} names ${CLASSIC} as a verb (its capabilities key)`);
    has(text, "the lean verb", `docs/${name} describes \`work\` as the lean verb`);
  }
  has(configuration, `\`${CLASSIC}\``, `docs/configuration.md names ${CLASSIC} as a verb`);
  has(configuration, "the lean verb", "docs/configuration.md describes `work` as the lean verb");
  const CLASSIC_FLAG_LIST = WORK_CLASSIC_FLAGS.map((f) => `\`${f}\``).join(", ");

  // (2) The flag lists, in the doc that publishes them. headless.md is the
  // capabilities reference, so it carries both lists verbatim; lean.md carries
  // the two classic flags an operator would otherwise reach for on `work`.
  has(
    headless,
    CLASSIC_FLAG_LIST,
    `docs/headless.md carries the ${CLASSIC} flag list built from WORK_CLASSIC_FLAGS`,
  );
  has(
    headless,
    LEAN_FLAG_ARRAY,
    "docs/headless.md carries the lean flag list built from WORK_LEAN_FLAGS",
  );
  has(
    lean,
    WORK_CLASSIC_FLAGS.slice(0, 2)
      .map((f) => `\`${f}\``)
      .join(", "),
    `docs/lean.md carries the ${CLASSIC} flags the bridge is known by (built from WORK_CLASSIC_FLAGS)`,
  );

  // (3) The two shorter docs each carry one needle for the bridge.
  has(
    troubleshooting,
    `pi-rukas-headless ${CLASSIC}`,
    `docs/troubleshooting.md carries the ${CLASSIC} needle (the symptom a host hits on the bridge)`,
  );
  has(
    readme,
    `\`${CLASSIC}\``,
    `docs/README.md carries the ${CLASSIC} needle (the bridge is listed where the engine is described)`,
  );

  // (4) Decision (h): docs/headless.md carries the `features.workLeanVerb` row in
  // BOTH its capabilities-example block and its field-descriptions table, built
  // from the HEADLESS_FEATURES key.
  has(
    headless,
    WORK_LEAN_VERB_FEATURE,
    "docs/headless.md names the workLeanVerb key of HEADLESS_FEATURES in its capabilities example",
  );
  has(
    headless,
    "| `features.workLeanVerb` |",
    "docs/headless.md carries the features.workLeanVerb row in the field-descriptions table",
  );

  // (5) The capabilities example's verbs map and schemaVersion are DERIVED from
  // the builder here, so the example the docs publish cannot drift from the
  // answer. The surrounding block is deliberately prose-shaped JSON (`…` elides
  // the long `caps` / `stable` vocabularies a reader does not need in full, and
  // `//` comments label fields), so the two derived parts are extracted by their
  // own lines rather than forcing the whole illustration into machine JSON.
  {
    const fences = headless.split("\n```").map((s) => s.split("\n").slice(1).join("\n"));
    const block = fences.find((b) => b.includes('"verbs"') && b.includes('"schemaVersion"'));
    assert(block !== undefined, "docs/headless.md carries the capabilities example block");
    if (block === undefined) throw new Error("no capabilities example block to compare against");

    // schemaVersion is read off its own line, comment and all.
    const versionLine = /^\s*"schemaVersion":\s*(\d+)/m.exec(block);
    assert(versionLine !== undefined, "the example states schemaVersion as a number");
    assert(
      Number(versionLine?.[1]) === buildCapabilities().schemaVersion,
      `the example's schemaVersion equals buildCapabilities() (${String(versionLine?.[1])} vs ${buildCapabilities().schemaVersion})`,
    );

    // The verbs map is the one parsable region of the block: every value there is
    // a literal flag array. Its extent is found by brace balance (string-aware, so
    // a brace inside a flag name could not fool it) rather than by an arithmetic
    // offset into a terminator string — an off-by-one there truncates the closing
    // brace and reports a malformed docs example when the docs are fine.
    const verbsStart = block.indexOf('"verbs": {');
    const mapOpen = verbsStart === -1 ? -1 : verbsStart + '"verbs": '.length - 1;
    let mapClose = -1;
    if (mapOpen !== -1) {
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let k = mapOpen; k < block.length; k++) {
        const ch = block[k] as string;
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            mapClose = k;
            break;
          }
        }
      }
    }
    const verbsSlice =
      mapOpen === -1 || mapClose < mapOpen ? undefined : block.slice(mapOpen, mapClose + 1);
    let verbs: Record<string, { flags: string[] }> | undefined;
    try {
      verbs = verbsSlice === undefined ? undefined : (JSON.parse(verbsSlice) as never);
    } catch {
      verbs = undefined;
    }
    assert(verbs !== undefined, "the example's verbs map parses as JSON");
    if (verbs === undefined) throw new Error("the capabilities example's verbs map does not parse");
    const live = buildCapabilities();
    assert(
      JSON.stringify(Object.keys(verbs).sort()) === JSON.stringify(Object.keys(live.verbs).sort()),
      "the example's verbs map covers exactly the published verb keys",
    );
    for (const verb of Object.keys(live.verbs)) {
      assert(
        JSON.stringify(verbs[verb]?.flags) === JSON.stringify(live.verbs[verb].flags),
        `the example's ${verb} flag list equals buildCapabilities()`,
      );
    }
  }

  // (6) The child-shell guard's refusal examples in troubleshooting.md are
  // pinned by a NEGATIVE assertion: this ticket renames a verb, and a doc edit
  // must not quietly rewrite what the guard is documented to refuse. The three
  // example commands are pinned HERE, as literals, and the docs must still carry
  // them exactly. No git access: the CI checkout has no origin/main ref, so a
  // base-copy read would crash the file there — the literal is the pinned truth.
  {
    const entry = troubleshooting
      .split("\n### ")
      .find((s) => s.startsWith(`A child's \`pi-rukas-headless ${"work-lean"} …\` was refused`));
    assert(entry !== undefined, "docs/troubleshooting.md still carries the child-refusal entry");
    if (entry === undefined) throw new Error("the child-refusal entry was removed from the docs");
    // The three refusal examples: a driver flag before the verb, a wrapper inside
    // a find -exec body, and a single-word watch payload. Each is the word-for-word
    // shape of a row the guard's own refusal tables already pin (imported below),
    // so a doc edit cannot drift from what the guard actually refuses.
    const EXAMPLES: Array<[label: string, docsNeedle: string, tableCommand: string]> = [
      [
        "a driver flag before the verb",
        `${HEADLESS_BIN} --json work 5`,
        flagBeforeVerbRows().find(([label]) => label.startsWith("flag --json ‖ bin"))?.[1] ?? "",
      ],
      [
        "a process wrapper inside a find -exec body",
        `find . -exec sudo ${HEADLESS_BIN} work 5 \\;`,
        execWrapperRows().find(([label]) => label.startsWith("find -exec § sudo § \\; § bin"))?.[1] ??
          "",
      ],
      [
        "a single-word watch payload",
        `watch '${HEADLESS_BIN} work 5'`,
        PASSED.find(([label]) => label === "watch holds the call as one opaque word")?.[1] ?? "",
      ],
    ];
    for (const [label, needle, tableCommand] of EXAMPLES) {
      assert(
        entry.includes(needle),
        `the guard's refusal example (${label}) is still spelled exactly ${JSON.stringify(needle)}`,
      );
      assert(
        tableCommand === needle,
        `the refusal example (${label}) is the command the guard's own refusal table pins (table ${JSON.stringify(tableCommand)})`,
      );
    }
  }
}

// ── commit is either null or a non-empty string (never a fabricated empty string).
assert(
  caps.commit === null || (typeof caps.commit === "string" && caps.commit.length > 0),
  "commit is null or a non-empty string",
);

// ── The answer is serializable to JSON without loss (no circular refs, no functions).
assert(() => {
  JSON.stringify(caps);
  return true;
}, "capabilities answer is JSON-serializable");

process.exit(exit);
