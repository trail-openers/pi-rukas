/**
 * lib/lean-adopt-land — the end-to-end adopt-then-land rows for #3041, each scenario driven in
 * a CHILD `bun` process whose only job is ONE `adoptRig` and ONE verb call.
 *
 * The rows certify through the PRODUCTION path — the real `directProofReview`, the real
 * `certify()` over the run's own reads, and the real ci and land handlers over the fake forge —
 * and nothing a row can build reaches a certificate: only the run's own gate, review and forge
 * answer them. They run in children because the in-process rig shares everything the engine
 * shares with a live host — module registries, cached resolutions, per-process record caches —
 * and a row that asserts what ONE adopted run earned must not be graded on what an earlier row's
 * run left on those. A child answers over stdout between `BEGIN`/`END` sentinels; a child that
 * died before writing its reply is the child's own failure, never a verdict.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gitTestEnv } from "./git-test-env.ts";
import type { makeAssert } from "./lean-engine-fixtures.ts";

/** What the row asserts on: the review's certificate, the walk, the forge's own state. */
export interface AdoptLandEvidence {
  walk: string;
  cert?: {
    causes: string[];
    head: string | null;
    shas: Record<string, string | null>;
  };
  merged: boolean;
  mergedAt?: string;
  landState?: string;
  handbackCause?: string;
  /** The seat's recorded prompts, for the row that counts who was bought. */
  prompts?: number;
  /** The commit the row adopted — the head every equality in the rows measures. */
  adoptedHead?: string;
}

/** The project's committed gate config: the roster the gate runs, and the row's runner as its bin.
 *  The report is the whole word `{report}`, and the template stays non-pytest: the derived roster
 *  hands a non-pytest runner pytest's `--junitxml` flag, and the gate's roster leg refuses a
 *  non-pytest derived bin before the runner is ever asked, so the row states `verify.roster`. */
export const GATE_WORK_JSON = JSON.stringify({
  version: 1,
  // The run may merge: land's permission reads this same committed config (a refusal is what the
  // land row would otherwise record — a permission, not the certificate).
  autoMerge: true,
  verify: {
    roster: "lean-row-runner {report} {dir}",
    test: "lean-row-runner {file}",
    testDir: "tests",
    testGlob: "test_*.py",
    // The `ci` step's full tier: a command that exits 0 is the tier's green, and the row's runner
    // exists in the run's bin for the roster leg's sake.
    full: "true",
  },
});

/** The proof seat's whole reply: the grammar's last word alone. */
const CLEAN_PROOF_REPLY = "REVIEW: DONE";

/** The runner file's bytes — `installRowRunner` in `test-headless-work-lean-adopt.ts` installs them. */
const ROW_RUNNER_SCRIPT = [
  "#!/bin/sh",
  // The report the gate reads is this run's bytes and nobody else's: a stale report from a
  // base-tree run whose files the head no longer holds would otherwise be read as this run's.
  // The gate's own cleanup removes it before the next ask; this only closes the window a base
  // leg that never got to run would otherwise leave open.
  'for a in "$@"; do [ -f "$a" ] || continue; rm -f "$a" 2>/dev/null; done',
  // Each suite file names its own tests after itself, so a report naming only the base tree's
  // files is distinguishable from one naming the tree it was run in — which is the half of the
  // roster's judgement a fake runner could otherwise fake.
  'report=""',
  'files=""',
  'for a in "$@"; do',
  '  if [ -z "$report" ]; then report="$a"; else files="$files $a"; fi',
  "done",
  'cases=""',
  // The suite files are the tree the runner is pointed at: the JUNIT names come from the suite
  // the base commit actually holds, which the gate's listing is the other half of judging.
  'for d in $files; do',
  '  for f in "$d"/tests/test_*.py; do',
  '    [ -f "$f" ] || continue',
  '    n=$(basename "$f" .py)',
  '    cases="$cases<testcase classname=\\"$n\\" name=\\"test_$n\\"/>"',
  "  done",
  "done",
  'printf \'<testsuite>%s</testsuite>\n\' "$cases" > "$report"',
  "exit 0",
  "",
].join("\n");

/** The proof seat's bytes: the child the review dispatches answers the grammar with no finding,
 *  and EVERY other seat's kickoff gets recorded — so a row that asserts no builder was dispatched
 *  can tell the review's own child (whose prompt the proof grammar fills) from a builder (whose
 *  prompt names neither). */
/** The reply a seat's child answers the RPC stream with, and the line the fake reads as the
 *  reviewer's verdict. A seat that is not the proof reviewer — the builder every OTHER step buys
 *  — gets this line for `REVIEW: DONE` and the walk still sees a review child's grammar reply;
 *  the rows only ever read the run's record and the forge. */
const PROOF_SEAT_SCRIPT = (reply: string): string =>
  [
    "#!/bin/sh",
    'if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi',
    "IFS= read -r KICKOFF",
    // Record every seat's kickoff EXCEPT the proof reviewer's — its prompt quotes the grammar's
    // own `REVIEW: DONE` line, so the builder's kickoff is the one that never names the grammar.
    // The reply is written as a HERE-DOCUMENT, not a `printf`: the JSON line's `\n` is literal
    // text a shell must pass through byte for byte.
    'case "$KICKOFF" in *"last line"*) ;; *) printf "%s\\n" "$KICKOFF" >> "$ADOPT_BIN/prompts" ;; esac',
    "cat << 'PROOF_SEAT_EOF'",
    JSON.stringify({
      type: "agent_end",
      messages: [{ role: "assistant", content: [{ type: "text", text: reply }] }],
    }),
    "PROOF_SEAT_EOF",
    "while IFS= read -r LINE; do :; done",
    "",
  ].join("\n");

/**
 * The child's script. It builds ONE rig, arms the row's gate config and seats, drives one
 * `work-lean --adopt` through the whole walk, and answers with the row's evidence between the
 * sentinels. It is written into a scratch dir (not the repo) and run by `bun`; the specifiers are
 * absolute so the child loads the production sources straight from disk, as the in-process rig does.
 */
const CHILD = (fixture: string): string =>
  `
import { adoptRig } from ${JSON.stringify(fixture)};
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const GATE = ${JSON.stringify(GATE_WORK_JSON)};
const RUNNER = ${JSON.stringify(ROW_RUNNER_SCRIPT)};
const call = JSON.parse(process.argv[2] ?? "{}");
const rig = await adoptRig({
  issue: 7,
  commits: ["src/retry.ts", "src/backoff.ts"],
  workJson: GATE,
  baseFiles: {
    "tests/test_base.py": "def test_base():\\n    assert True\\n",
    "tests/test_retry.py": "def test_retry():\\n    assert True\\n",
    "tests/test_backoff.py": "def test_backoff():\\n    assert True\\n",
  },
  ...(call.body === undefined ? {} : { body: call.body }),
  ...(call.issueFails === true ? { issueFails: true } : {}),
});
try {
  // The runner is the row's own file too: the gate's roster leg looks the bin up on PATH, and
  // a shared path would answer for whichever row armed it last.
  const runner = join(dirname(rig.piStub), "lean-row-runner");
  writeFileSync(runner, RUNNER);
  chmodSync(runner, 0o755);
  const r = await rig.verb(["7", "--adopt", rig.adoptedHead], {
    PI_ENSEMBLE_LEAN_DIRECT_LAND: "1",
    PI_ENSEMBLE_PI_BIN: call.seat === "stub" ? rig.piStub : (call.seatFile as string),
  });
  const review = r.run?.steps.find((s) => s.state === "review");
  // The cause a refused merge is named by: the handback report when the run reached the reporting
  // step, and the message the refusing step itself recorded when the throw ended the run short of
  // it. A row that reads only the report cannot tell a named refusal from no refusal at all.
  const handback = [...(r.run?.steps ?? [])].reverse().find((s) => s.state === "handback");
  const errored = [...(r.run?.steps ?? [])].reverse().find((s) => s.outcome?.kind === "error");
  const cause = [handback?.outcome?.report, errored?.outcome?.message, errored?.outcome?.reason]
    .filter((t): t is string => typeof t === "string")
    .join(" | ");
  const forge = rig.forge.read();
  process.stdout.write("\\u0000BEGIN\\u0000" + JSON.stringify({
    walk: r.walk,
    cert: review?.outcome?.directCertificate,
    merged: forge.merged,
    ...(forge.mergedAt === undefined ? {} : { mergedAt: forge.mergedAt }),
    ...(r.run?.result === undefined ? {} : { landState: r.run.state }),
    ...(cause === "" ? {} : { handbackCause: cause }),
    prompts: existsSync(join(process.env.ADOPT_BIN ?? "", "prompts"))
      ? readFileSync(join(process.env.ADOPT_BIN ?? "", "prompts"), "utf8")
          .split("\\n")
          .filter((l) => l !== "")
          .filter((p) => !(JSON.parse(p).message ?? "").includes("last line")).length
      : 0,
    adoptedHead: rig.adoptedHead,
  }) + "\\u0000END\\u0000");
} finally {
  delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  rig.dispose();
}
`;

/** The reply the child writes between sentinels, delimited so a stray log line cannot be mistaken for it. */
const BEGIN = "\u0000BEGIN\u0000";
const END = "\u0000END\u0000";

const EXTENSION = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Drive one adopt-then-land scenario in its own child process. A child that died before writing
 * its reply is reported as the child's own failure — an absent answer is never read as a verdict.
 */
export function driveAdoptLand(call: {
  seat?: "proof" | "stub";
  body?: string;
  issueFails?: boolean;
}): AdoptLandEvidence {
  const dir = mkdtempSync(join(tmpdir(), "lean-adopt-land-"));
  const child = join(dir, "child.ts");
  writeFileSync(child, CHILD(join(EXTENSION, "smoke-tests", "lib", "lean-adopt-fixture.ts")));
  // The seat is the row's own file: a later spawn resolves the binary once per process, so a
  // shared path would answer for whichever row armed it last.
  const seatFile = join(dir, "pi-proof-seat");
  writeFileSync(seatFile, PROOF_SEAT_SCRIPT(CLEAN_PROOF_REPLY));
  chmodSync(seatFile, 0o755);
  const r = spawnSync(process.execPath, [child, JSON.stringify({ ...call, seatFile })], {
    cwd: EXTENSION,
    encoding: "utf8",
    env: { ...gitTestEnv(), PATH: process.env.PATH ?? "" },
    timeout: 240_000,
  });
  const out = r.stdout ?? "";
  const at = out.lastIndexOf(BEGIN);
  const end = out.lastIndexOf(END);
  if (at < 0 || end < at) {
    const why = (r.stderr ?? "").trim() || `child exited ${String(r.status ?? -1)}`;
    throw new Error(`adopt-land child produced no reply: ${why.slice(0, 400)}`);
  }
  try {
    return JSON.parse(out.slice(at + BEGIN.length, end)) as AdoptLandEvidence;
  } catch (err) {
    throw new Error(`adopt-land child replied unreadably: ${String((err as Error).message)}`);
  }
}

/** The assertions every land row makes on one child's answer, so the caller's runner reports its own way. */
export function assertAdoptLand(
  got: AdoptLandEvidence,
  assert: ReturnType<typeof makeAssert>["assert"],
  label: string,
): void {
  assert(
    got.cert !== undefined,
    `${label}: the review recorded a certificate (${JSON.stringify(got).slice(0, 200)})`,
  );
  assert(
    got.walk.startsWith("ready:adopted publish:"),
    `${label}: the walk is the adopted walk (${got.walk})`,
  );
  assert(!got.walk.includes("direct"), `${label}: no direct step entered the log (${got.walk})`);
}
