/**
 * smoke-tests/test-lean-direct-certificate-record — the gate record the shadow certificate reads (#2676).
 *
 *  - (V) a value the in-memory record cannot mean (NaN, a string, a negative number, an unknown verdict)
 *    withholds and never reaches the certificate; a full roster is read by its numbers;
 *  - (E) the certificate made in the run is the one made from the same record saved and loaded, and it
 *    loads back as it was written; a record the loader refuses has nothing to compare with, and withholds;
 *  - (F) the fix loop's own reading is held to the same rule;
 *  - (O) `PI_ENSEMBLE_LEAN_DIRECT_CERTIFY=0` withholds, for the direct reading and the loop's.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ProofFacts, gatherCertificate } from "../src/lean-direct-certificate-read.ts";
import { buildOutcome } from "../src/lean/state-outcome.ts";
import { type Step, loadRun, saveRun } from "../src/lean/state.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ctxFor, depsWith } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const X = "a".repeat(40);
const Y = "b".repeat(40);
const root = mkdtempSync(path.join(tmpdir(), "lean-cert-"));
const body = renderPiSpec({
  problem: "p",
  criteria: [{ id: "AC1", text: "t", verify: "command", command: "tests/x.sh" }],
  size: "S",
});
const GREEN = {
  verdict: "green",
  verifiedHead: X,
  reason: "green",
  legSeconds: { roster: 1.5 },
  commandCriteria: { AC1: "passed" },
  roster: { total: 3, failed: 0, baseVersionRed: 0, editedFiles: [] },
};

const stepsOf = (record: object): Step[] =>
  [
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 1,
      // The types forbid what these rows are about.
      outcome: { kind: "delivered", directHead: X, directVerify: JSON.parse("{}") },
    },
    {
      key: "7:publish:0",
      state: "publish",
      startedAt: 2,
      outcome: { kind: "ok", publishedHead: X },
    },
  ].map((s) =>
    s.state === "direct" ? { ...s, outcome: { ...s.outcome, directVerify: record } } : s,
  ) as Step[];

/** The certificate over `steps`; the two git reads answer the delivered head and an empty range. */
const gather = (steps: Step[], fix?: ProofFacts["fix"]) => {
  const head = fix?.head ?? X;
  const facts: ProofFacts = {
    head: X,
    issueBody: body,
    autoMerge: true,
    origin: X,
    judged: [],
    complete: true,
    ...(fix === undefined ? {} : { fix }),
  };
  return gatherCertificate(
    { ...ctxFor(root, X, "lean/issue-7"), steps },
    depsWith({
      exec: async (_cmd, o) => ({
        stdout: o?.argv?.includes("rev-parse") ? `${head}\n` : "",
        stderr: "",
      }),
    }),
    facts,
    false,
  );
};

/** The same steps through the run's own file, or `undefined` when the loader refuses them. */
const reloaded = (steps: Step[]): Step[] | undefined => {
  saveRun(root, { ...ctxFor(root, X, "lean/issue-7").run, steps });
  try {
    return loadRun(root, 7)?.steps;
  } catch {
    return undefined;
  }
};

const UNREADABLE = "gate-unreadable,roster-missing,command-criterion-not-passed,sha-unread";
const roster = (over: object) => ({ ...GREEN, roster: { ...GREEN.roster, ...over } });
const ROWS: [string, object, string, "loads" | "refused"][] = [
  ["the clean record", GREEN, "", "loads"],
  ["no leg seconds", { ...GREEN, legSeconds: undefined }, "", "loads"],
  ["a full roster", roster({ failed: [], baseVersionRed: [], passed: ["a"] }), "", "loads"],
  ["a full roster, red", roster({ baseVersionRed: ["a.py"] }), "roster-land-rule", "loads"],
  [
    "a full roster, an edited file beside a failure",
    roster({ failed: ["x"], editedFiles: ["a.py"] }),
    "roster-land-rule",
    "loads",
  ],
  ["a NaN in the roster", roster({ failed: Number.NaN }), "roster-missing", "loads"],
  ["a NaN base count", roster({ baseVersionRed: Number.NaN }), "roster-missing", "loads"],
  ["a string in the roster", roster({ failed: "0" }), "roster-missing", "loads"],
  ["a negative total", roster({ total: -1 }), "roster-missing", "loads"],
  ["a roster in words", { ...GREEN, roster: "many" }, "roster-missing", "loads"],
  ["seconds that are NaN", { ...GREEN, legSeconds: { roster: Number.NaN } }, UNREADABLE, "refused"],
  ["seconds in words", { ...GREEN, legSeconds: { roster: "1" } }, UNREADABLE, "refused"],
  ["negative seconds", { ...GREEN, legSeconds: { roster: -1 } }, UNREADABLE, "refused"],
  ["seconds that are a number", { ...GREEN, legSeconds: 3 }, UNREADABLE, "refused"],
  ["an unknown verdict", { ...GREEN, verdict: "pass" }, UNREADABLE, "refused"],
  ["a green at no commit", { ...GREEN, verifiedHead: undefined }, UNREADABLE, "refused"],
  [
    "a command that did not pass",
    { ...GREEN, commandCriteria: { AC1: "no" } },
    UNREADABLE,
    "refused",
  ],
  ["a cut that is no boolean", { ...GREEN, wallCut: "yes" }, "gate-cut", "loads"],
  ["a cut that is NaN", { ...GREEN, wallCut: Number.NaN }, "gate-cut", "loads"],
  ["a record that is null", JSON.parse("null"), UNREADABLE, "refused"],
];
for (const [what, record, causes, load] of ROWS) {
  const steps = stepsOf(record);
  const here = await gather(steps);
  assert(
    here.causes.join() === causes,
    `(V) ${what}: ${causes || "certified"} (${here.causes.join()})`,
  );
  const review = { kind: "done", directCertificate: here };
  const back = buildOutcome(JSON.parse(JSON.stringify(review)), "review").directCertificate;
  assert(JSON.stringify(back) === JSON.stringify(here), `(E) ${what}: the certificate loads back`);
  const disk = reloaded(steps);
  assert((disk === undefined) === (load === "refused"), `(E) ${what}: the record ${load}`);
  if (disk !== undefined)
    assert(
      JSON.stringify(await gather(disk)) === JSON.stringify(here),
      `(E) ${what}: the same certificate from the record on disk`,
    );
}

// (F) and (O): a moved head, whose direct sha differs whatever the loop read.
const loop = (gate: object): ProofFacts["fix"] => ({
  head: Y,
  remaining: 0,
  unfixed: 0,
  disputed: 0,
  witnesses: 1,
  origin: Y,
  ...{ gate: gate as NonNullable<NonNullable<ProofFacts["fix"]>["gate"]> },
});
const AT_Y = { ...GREEN, verifiedHead: Y };
for (const [what, gate, causes] of [
  ["a clean reading", AT_Y, "shas-differ"],
  [
    "seconds that are NaN",
    { ...AT_Y, legSeconds: { full: Number.NaN } },
    "gate-unreadable,roster-missing,command-criterion-not-passed,sha-unread,shas-differ",
  ],
  ["a negative total", { ...AT_Y, roster: { total: -3 } }, "roster-missing,shas-differ"],
] as const) {
  const c = await gather(stepsOf(GREEN), loop(gate));
  assert(c.causes.join() === causes, `(F) the loop's ${what}: ${causes} (${c.causes.join()})`);
}
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_CERTIFY: "0" }, async () => {
  const direct = await gather(stepsOf(GREEN));
  assert(
    direct.causes.join() === "certify-switched-off" && !direct.certified.unprovenDisclosed,
    `(O) a direct green that may not certify is no certificate (${direct.causes.join()})`,
  );
  const moved = await gather(stepsOf(GREEN), loop(AT_Y));
  assert(
    moved.causes.join() === "certify-switched-off,shas-differ",
    `(O) nor is the loop's (${moved.causes.join()})`,
  );
});

rmSync(root, { recursive: true, force: true });
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-certificate-record");
