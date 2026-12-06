/**
 * smoke-tests/test-lean-direct-certificate — the shadow certificate's rule and its load (#2676).
 *
 *  - (C) a clean direct head is certified under both answers to the open question about unproven
 *    findings, and the record survives its own round trip through the state loader;
 *  - (W) every cause that keeps a draft has a row: one fact changed, exactly that cause listed;
 *  - (B) a gate record counts only at the head it names, which is the one `shas.gate` names, and the
 *    direct one only at the direct head;
 *  - (Z) a green gate with no leg behind it, or with no test, is no certificate;
 *  - (Q) `withheldOnlyByUnproven` is true for an unproven HIGH/CRITICAL alone, and for nothing else;
 *  - (L) an edited, older, reordered or garbage record is dropped on load, the load never fails, and the
 *    rest of the outcome is untouched; a certificate on a step that is not `review` is dropped too, and
 *    so is one whose roster is not the compact form the rule reads;
 *  - (D) the direct gate's record keeps the roster's numbers and the clock's cut, an older record loads
 *    without them, and a garbage roster is dropped.
 */
import {
  CERTIFICATE_CAUSES,
  type CertificateCause,
  type CertificateFacts,
  certify,
  directCertificateField,
} from "../src/lean-direct-certificate.ts";
import { buildDirectVerify, directVerifyProblem } from "../src/lean-direct-fields.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const H = "a".repeat(40);
const OTHER = "b".repeat(40);

const CLEAN: CertificateFacts = {
  head: H,
  gate: {
    from: "direct",
    head: H,
    verdict: "green",
    cut: false,
    certifySwitchedOff: false,
    legSeconds: { roster: 1.5 },
    roster: { total: 12, failed: 0, baseVersionRed: 0, editedFiles: [] },
  },
  criteria: { commands: { AC1: "passed" }, manual: 0, test: 2 },
  review: {
    switchedOff: false,
    complete: true,
    refMoved: false,
    blocking: 0,
    unfixed: 0,
    disputed: 0,
    unproven: 0,
    refused: 0,
    witnesses: null,
  },
  autoMerge: true,
  authorAllowed: null,
  gateFiles: [],
  shas: { direct: H, gate: H, reviewed: H, published: H, origin: H, worktree: H, pr: null },
};
const withGate = (over: Partial<CertificateFacts["gate"]>) => ({
  ...CLEAN,
  gate: { ...CLEAN.gate, ...over },
});
const withReview = (over: Partial<CertificateFacts["review"]>) => ({
  ...CLEAN,
  review: { ...CLEAN.review, ...over },
});
const withRoster = (over: object) =>
  withGate({ roster: { total: 12, failed: 0, baseVersionRed: 0, editedFiles: [], ...over } });
/** A record the types forbid: the roster as a hand-edited file could hold it. */
const arrayRoster = (over: object) => withRoster(JSON.parse(JSON.stringify(over)));
const withCommands = (commands: Record<string, "passed" | "not-run" | "unrecorded">) => ({
  ...CLEAN,
  criteria: { commands, manual: 0, test: 0 },
});

// (C) certified, and loaded back byte for byte.
{
  const c = certify(CLEAN);
  assert(
    c.certified.unprovenWithholds && c.certified.unprovenDisclosed && c.causes.length === 0,
    `(C) a clean head is certified (${c.causes.join()})`,
  );
  assert(c.shasEqual === null, "(C) an unread PR head is neither equal nor different");
  const all = certify({ ...CLEAN, shas: { ...CLEAN.shas, pr: H } });
  assert(all.shasEqual === true, "(C) seven equal shas are equal");
  const oc = { kind: "done", reason: "r", directCertificate: c };
  const loaded = buildOutcome(JSON.parse(JSON.stringify(oc)), "review");
  assert(outcomeProblem({ ...oc }, "review") === undefined, "(C) the loader accepts the outcome");
  assert(
    JSON.stringify(loaded) === JSON.stringify(oc),
    "(C) and carries the certificate unchanged",
  );
}

// (W) one changed fact, one cause. The rows cover the whole list.
const ROWS: [string, CertificateFacts, CertificateCause][] = [
  ["the gate is absent", withGate({ verdict: "absent" }), "gate-absent"],
  ["the gate is red", withGate({ verdict: "red" }), "gate-red"],
  ["the gate is unknown", withGate({ verdict: "unknown" }), "gate-unknown"],
  ["the gate's record is unreadable", withGate({ verdict: "unreadable" }), "gate-unreadable"],
  [
    "the direct gate may not certify",
    withGate({ certifySwitchedOff: true }),
    "certify-switched-off",
  ],
  ["the clock cut the gate", withGate({ cut: true }), "gate-cut"],
  ["the gate read another head", withGate({ head: OTHER }), "gate-not-at-head"],
  ["the roster is missing", withGate({ roster: null }), "roster-missing"],
  ["no roster test passed at head", withRoster({ total: 32, failed: 32 }), "roster-no-pass"],
  [
    "a capped record that cannot show a pass",
    withRoster({ total: 250, failed: 200 }),
    "roster-no-pass",
  ],
  ["a base test version is red", withRoster({ baseVersionRed: 1 }), "roster-land-rule"],
  [
    "an edited test beside a failure",
    withRoster({ failed: 1, editedFiles: ["tests/a.py"] }),
    "roster-land-rule",
  ],
  ["the review is switched off", withReview({ switchedOff: true }), "review-switched-off"],
  ["the review did not complete", withReview({ complete: false }), "review-incomplete"],
  ["a ref moved", withReview({ refMoved: true }), "ref-moved"],
  ["a finding is UNFIXED", withReview({ unfixed: 1 }), "finding-unfixed"],
  ["a finding remains", withReview({ blocking: 1 }), "finding-remaining"],
  ["a finding is disputed", withReview({ disputed: 1 }), "finding-disputed"],
  ["a HIGH is unproven", withReview({ unproven: 1 }), "unproven-high-critical"],
  ["the criteria are unread", { ...CLEAN, criteria: null }, "criteria-unread"],
  [
    "a criterion is manual",
    { ...CLEAN, criteria: { commands: {}, manual: 1, test: 0 } },
    "manual-criterion",
  ],
  [
    "a command criterion did not run",
    withCommands({ AC1: "passed", AC2: "not-run" }),
    "command-criterion-not-passed",
  ],
  [
    "a command criterion failed",
    withCommands({ AC1: "unrecorded" }),
    "command-criterion-not-passed",
  ],
  ["a sha is unread", { ...CLEAN, shas: { ...CLEAN.shas, origin: null } }, "sha-unread"],
  ["no head", { ...CLEAN, head: null }, "sha-unread"],
  ["the range is unread", { ...CLEAN, gateFiles: null }, "touched-files-unread"],
  ["the author is not allowed", { ...CLEAN, authorAllowed: false }, "author-not-allowed"],
  ["a gate file is touched", { ...CLEAN, gateFiles: [".pi/work.json"] }, "touches-gate-file"],
];
// The merge grant is land's alone (lean-land-grant.ts, caller --merge first): autoMerge never withholds.
for (const [what, facts] of [
  ["autoMerge is off", { ...CLEAN, autoMerge: false }],
  ["autoMerge is unread", { ...CLEAN, autoMerge: null }],
] as const) {
  const c = certify(facts);
  assert(c.causes.length === 0 && c.certified.unprovenWithholds, `(P) ${what}: certifies (${c.causes.join()})`);
}
// `direct` and `gate` have rows of their own (B): the gate's record is bound to them as well.
for (const sha of Object.keys(CLEAN.shas).filter((s) => s !== "direct" && s !== "gate"))
  ROWS.push([`${sha} differs`, { ...CLEAN, shas: { ...CLEAN.shas, [sha]: OTHER } }, "shas-differ"]);
for (const [what, facts, cause] of ROWS) {
  const c = certify(facts);
  assert(
    c.causes.join() === cause && !c.certified.unprovenWithholds,
    `(W) ${what}: ${cause} alone (${c.causes.join()})`,
  );
  assert(
    c.withheldOnlyByUnproven === (cause === "unproven-high-critical") &&
      c.certified.unprovenDisclosed === c.withheldOnlyByUnproven,
    `(Q) ${what}: withheldOnlyByUnproven is ${String(c.withheldOnlyByUnproven)}`,
  );
  const back = directCertificateField({ kind: "error", directCertificate: c }, "review");
  assert(JSON.stringify(back.directCertificate) === JSON.stringify(c), `(W) ${what}: loads back`);
}
{
  const c = certify(withRoster({ total: 250, failed: 200, passed: 50 }));
  assert(
    c.causes.length === 0 && c.schema === 4,
    `(W) a counted pass above the cap certifies, schema 4 (${c.causes.join()})`,
  );
}
for (const cause of CERTIFICATE_CAUSES)
  assert(
    ROWS.some((r) => r[2] === cause),
    `(W) ${cause} has a row`,
  );

// (B) the direct gate's record counts only for the direct head; the fix loop's own reading for its own.
{
  const moved = { ...CLEAN, shas: { ...CLEAN.shas, direct: OTHER } };
  assert(
    certify(moved).causes.join() === "gate-not-at-head,shas-differ",
    "(B) a direct record that names another commit than the direct head is not evidence",
  );
  assert(
    certify({ ...moved, gate: { ...CLEAN.gate, from: "fix-loop" } }).causes.join() ===
      "shas-differ",
    "(B) the loop's reading at its final head is about that head",
  );
  for (const [what, facts, causes] of [
    ["no head", withGate({ head: null }), "gate-not-at-head"],
    [
      "another head",
      { ...CLEAN, shas: { ...CLEAN.shas, gate: OTHER } },
      "gate-not-at-head,shas-differ",
    ],
  ] as const)
    assert(
      certify(facts).causes.join() === causes,
      `(B) a reading at ${what} is not the one shas.gate names (${certify(facts).causes.join()})`,
    );
}

// (Z) a green with nothing under it.
for (const [what, facts] of [
  ["no roster", withGate({ roster: null })],
  ["a roster of no test", withRoster({ total: 0 })],
] as const)
  assert(
    certify(facts).causes.join() === "roster-missing",
    `(Z) a green gate with ${what} is no certificate`,
  );

// (Q) beside any other cause the question does not decide the head.
{
  const c = certify({ ...withReview({ unproven: 1 }), criteria: null });
  assert(
    !c.withheldOnlyByUnproven && !c.certified.unprovenDisclosed && c.causes.length === 2,
    "(Q) an unproven finding beside another cause is not the only cause",
  );
}

// (L) dropped, never refused.
{
  const c = certify(withReview({ disputed: 1 }));
  const edit = (f: (o: Record<string, never>) => void): unknown => {
    const copy = JSON.parse(JSON.stringify(c));
    f(copy);
    return copy;
  };
  const note = { note: "ok" };
  const bad: [string, unknown][] = [
    ["causes emptied", edit((o) => Object.assign(o, { causes: [] }))],
    ["certified set", edit((o) => Object.assign(o.certified, { unprovenWithholds: true }))],
    ["a fact edited", edit((o) => Object.assign(o.review, { disputed: 0 }))],
    ["a fact and every answer edited under the old seal", { ...certify(CLEAN), seal: c.seal }],
    ["another schema", edit((o) => Object.assign(o, { schema: 0 }))],
    ["no schema", edit((o) => Reflect.deleteProperty(o, "schema"))],
    ["an extra key", edit((o) => Object.assign(o, { note: "ok" }))],
    ["a short head", edit((o) => Object.assign(o, { head: "abc123" }))],
    ["a negative count", edit((o) => Object.assign(o.review, { blocking: -1 }))],
    ["a list of garbage", [1, 2]],
    ["a string", "certified"],
    ["null", null],
    ["true", true],
    ["a number", 7],
    ["an empty object", {}],
    ["null parts", { gate: null, review: null, shas: null, criteria: null, head: null }],
    ["a garbage roster", edit((o) => Object.assign(o.gate, { roster: "many" }))],
    ["a roster in its array form", certify(arrayRoster({ failed: ["x"], editedFiles: ["a.py"] }))],
    [
      "a base test version red in its array form",
      certify(arrayRoster({ baseVersionRed: ["a.py"] })),
    ],
    [
      "a roster without its counts",
      certify(withGate({ roster: JSON.parse('{"total":12,"editedFiles":[]}') })),
    ],
    ["a roster with a key of its own", certify(arrayRoster({ note: "ok" }))],
    ["an unknown key in gate", certify(withGate(note))],
    ["an unknown key in review", certify(withReview(note))],
    ["an unknown key in shas", certify({ ...CLEAN, shas: { ...CLEAN.shas, ...note } })],
    [
      "an unknown key in criteria",
      certify({ ...CLEAN, criteria: { commands: {}, manual: 0, test: 0, ...note } }),
    ],
    ["garbage seconds", edit((o) => Object.assign(o.gate, { legSeconds: { roster: "1" } }))],
    ["garbage paths", edit((o) => Object.assign(o, { gateFiles: [{}] }))],
  ];
  for (const [what, value] of bad) {
    const oc = { kind: "done", reason: "r", directCertificate: value };
    assert(
      outcomeProblem({ ...oc }, "review") === undefined,
      `(L) ${what}: the load is not refused`,
    );
    assert(
      JSON.stringify(buildOutcome(oc, "review")) === JSON.stringify({ kind: "done", reason: "r" }),
      `(L) ${what}: dropped, and nothing else moves`,
    );
  }
  for (const kind of ["done", "fixed", "error"]) {
    const oc = { kind, directCertificate: certify(CLEAN) };
    for (const state of ["direct", "verify", "publish", "ci", "land", "handback"] as const)
      assert(
        outcomeProblem({ ...oc }, state) === undefined &&
          !("directCertificate" in buildOutcome(oc, state)),
        `(L) a certificate copied onto a ${state} step's ${kind} is dropped, and the load is not refused`,
      );
    assert(
      "directCertificate" in buildOutcome(oc, "review"),
      `(L) a review step's ${kind} keeps it`,
    );
  }
}

// (D) what the direct gate's record keeps.
{
  // What a `NaN` is on disk: unread, never "nothing recorded".
  const NULLS = [{ failed: null }, { baseVersionRed: null }, { editedFiles: null }].map((o) => ({
    total: 1,
    ...o,
  }));
  const old = { verdict: "green", verifiedHead: H, reason: "r" };
  const kept = buildDirectVerify({
    ...old,
    wallCut: true,
    projectRoster: {
      total: 900,
      passed: ["p"],
      failed: ["x", "y"],
      baseVersionRed: ["tests/b.py"],
      editedFiles: ["tests/a.py"],
    },
  });
  const want = { total: 900, failed: 2, baseVersionRed: 1, editedFiles: ["tests/a.py"], passed: 1 };
  assert(
    JSON.stringify(kept.roster) === JSON.stringify(want) && kept.wallCut === true,
    `(D) the roster's numbers and the cut are kept (${JSON.stringify(kept)})`,
  );
  const again = JSON.parse(JSON.stringify(kept));
  assert(
    directVerifyProblem(again) === undefined &&
      JSON.stringify(buildDirectVerify(again)) === JSON.stringify(kept),
    "(D) and survive the load",
  );
  assert(
    JSON.stringify(buildDirectVerify(old)) === JSON.stringify(old),
    "(D) an older record is rebuilt without them",
  );
  for (const roster of [
    "x",
    3,
    {},
    { total: -1 },
    { total: 1, editedFiles: [1] },
    [1],
    null,
    ...NULLS,
  ])
    assert(
      directVerifyProblem({ ...old, roster }) === undefined &&
        buildDirectVerify({ ...old, roster }).roster === undefined,
      `(D) a garbage roster is dropped: ${JSON.stringify(roster)}`,
    );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-certificate");
