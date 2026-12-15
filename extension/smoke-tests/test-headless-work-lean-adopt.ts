#!/usr/bin/env bun
/**
 * #2929 AC1/AC3/AC4/AC5 — the verb, the check, and the record, over real git.
 *
 * `work-lean <issue> --adopt <rev>` in process, through the production verb, the production
 * engine, the production handlers and the production machine, against a scratch repo whose
 * worktree holds real commits (lib/lean-adopt-fixture.ts):
 *
 *   (1) an adoption whose head descends from the run's base, touches no gate file, and sits in a
 *       clean tree RUNS: exit 10 (a handback, as a default-config direct run), the log holds
 *       `ready:adopted` and never a `direct` entry, the state file keeps the head, and the
 *       worktree's HEAD is still the adopted commit after the run — review, ci and land never
 *       moved or reset it;
 *   (2) AC4 — each refusal: a head that does not descend, a head that touches a gate file, a
 *       dirty tree, and an unresolvable rev. Each refuses at 40 before a step is written; none
 *       posts, none pushes, none resets;
 *   (3) AC5 — the head may be the stop-salvage reference a handoff names, kept in the object
 *       store by nothing else; the run accepts it and records the resolved oid;
 *   (4) the resume: a second start of the finished run answers from its own record and the head
 *       still stands; and `direct` never ran in either round. A start WITHOUT `--adopt` on an
 *       issue of its own runs the ordinary walk, whose log holds the `direct` entry;
 *   (5) an adopted head earns the merge through the PRODUCTION certificate: review runs the real
 *       reader, `certify()` seals from the run's own reads, and ci and land are the real handlers
 *       over the fake forge — the merged head is the adopted commit, and no certificate in the row
 *       is hand-built;
 *   (6) an adopted run whose forge cannot read the issue, and one whose body holds no `pi-spec`
 *       block, each hand back naming the certificate's own cause, and neither merges.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isAdoptedRun } from "../src/lean-direct-review-switch.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import type { Step } from "../src/lean/state.ts";
import { writeStopSalvageRef } from "../src/worktree-salvage.ts";
import { adoptRig } from "./lib/lean-adopt-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SELF = "test-headless-work-lean-adopt.ts";
const check = (cond: boolean, msg: string): void => assert(cond, `${SELF}: ${msg}`);

// ── (1) The accepted adoption: the walk skips direct, the head survives every later step.
{
  const rig = await adoptRig({ issue: 7, commits: ["src/retry.ts", "src/backoff.ts"] });
  try {
    const before = rig.wtHead();
    check(
      rig.commits.length === 2 && before === rig.adoptedHead,
      `(setup) the branch holds two real commits (${before.slice(0, 12)})`,
    );
    const r = await rig.verb(["7", "--adopt", rig.adoptedHead]);
    check(
      r.code === 10,
      `(1) the adopted run answers at its engine code (${r.code}; doc ${JSON.stringify(r.doc).slice(0, 200)}; stderr ${r.stderr.slice(0, 200)})`,
    );
    check(
      r.walk.startsWith("ready:adopted publish:"),
      `(1) the walk is ready:adopted then publish — no direct (${r.walk})`,
    );
    check(!r.walk.includes("direct"), `(1) the step log never holds a direct entry (${r.walk})`);
    check(
      r.run?.steps.find((s) => s.state === "ready")?.outcome?.adoptedHead === rig.adoptedHead,
      `(1) the record names the adopted head (${JSON.stringify(r.run?.steps[0]?.outcome).slice(0, 160)})`,
    );
    check(
      before === rig.adoptedHead && rig.wtHead() === rig.adoptedHead,
      `(1) the adopted commits stand after the whole walk (${rig.wtHead().slice(0, 12)})`,
    );
    check(
      rig.revList(rig.adoptedHead).includes(rig.baseSha),
      "(1) and they still descend from the base",
    );
    check(
      // The plain stub records EVERY seat's kickoff; this row counts only a builder's. The proof
      // reviewer (which the walk does dispatch) always quotes the grammar's own last-line rule in
      // its prompt, and a builder's prompt never does — the one shape that tells the two seats apart.
      rig.prompts().filter((p) => !(JSON.parse(p).message ?? "").includes("last line")).length === 0,
      `(1) no builder child was dispatched for the adopted head (${rig.prompts().length})`,
    );
    const f = rig.forge.read();
    check(
      f.opened,
      `(1) the adopted head still goes up for review (${JSON.stringify(f.calls).slice(0, 200)})`,
    );
    // The host's line names the adoption, so a host reading one sentence knows what ran.
    check(
      r.said.includes("adopt"),
      `(1) the host is told the run adopted (${r.said.slice(0, 200)})`,
    );
  } finally {
    rig.dispose();
  }
}

// ── (2) AC4: each refusal fails closed, before a step, before a push, before a reset.
{
  // (2a) A head that does not descend: the side branch git's own reflog would call unrelated.
  const rig = await adoptRig({ issue: 7 });
  try {
    // An unrelated ROOT commit: no ancestry at all, not merely a branch that forked before base.
    const unrelated = spawnSync(
      "git",
      ["commit-tree", "-m", "unrelated root", "4b825dc642cb6eb9a6060a55b8b7e8b4c1c9d1d5"],
      {
        cwd: rig.repoRoot,
        encoding: "utf8",
      },
    ).stdout.trim();
    const r = await rig.verb(["7", "--adopt", unrelated]);
    check(
      r.code === 40 && r.walk === "",
      `(2a) a head off the base's history is refused at 40 with no step at all (${r.code} "${r.walk}")`,
    );
    check(
      rig.forge.read().calls.every((c) => !String(c).includes("merge")) && !rig.forge.read().opened,
      "(2a) nothing was pushed or merged",
    );
    check(rig.wtHead() === rig.adoptedHead, "(2a) the tree was not reset");
  } finally {
    rig.dispose();
  }

  // (2b) A head that touches a gate file.
  const gf = await adoptRig({ issue: 7, commits: [".github/workflows/ci.yml"], gateFile: true });
  try {
    const r = await gf.verb(["7", "--adopt", gf.adoptedHead]);
    check(
      r.code === 40 && r.walk === "",
      `(2b) a head that touches a gate file is refused at 40 (${r.code} "${r.walk}")`,
    );
    check(!gf.forge.read().opened, "(2b) and no PR opened over it");
  } finally {
    gf.dispose();
  }

  // (2c) A dirty tree — bytes no commit holds cannot ride a record that says they were adopted.
  const dr = await adoptRig({ issue: 7, dirty: "scratch.ts" });
  try {
    const r = await dr.verb(["7", "--adopt", dr.adoptedHead]);
    check(
      r.code === 40 && r.walk === "",
      `(2c) a dirty worktree is refused at 40 (${r.code} "${r.walk}")`,
    );
  } finally {
    dr.dispose();
  }

  // (2d) A rev the clone cannot resolve: no adoption, no record, 40.
  const un = await adoptRig({ issue: 7 });
  try {
    const r = await un.verb(["7", "--adopt", "no-such-branch-or-sha"]);
    check(
      r.code === 40 && r.walk === "",
      `(2d) an unresolvable rev is refused at 40 with nothing written (${r.code} "${r.walk}")`,
    );
    check(
      !r.stderr.includes("Traceback") && r.stderr.length < 4000,
      `(2d) the refusal is words, not a crash (${r.stderr.slice(0, 160)})`,
    );
  } finally {
    un.dispose();
  }
}

// ── (3) AC5: the stop-salvage reference is an accepted adoption input.
{
  const rig = await adoptRig({ issue: 7 });
  try {
    // The teardown's own writer, at the head no branch holds once the branch is dropped.
    const head = rig.commits.at(-1) as string;
    spawnSync("git", ["branch", "-D", "lean/issue-7"], { cwd: rig.repoRoot, encoding: "utf8" });
    const ref = await writeStopSalvageRef(
      async (_c, o) => {
        const r = spawnSync("git", (o?.argv ?? []) as string[], {
          cwd: rig.repoRoot,
          encoding: "utf8",
        });
        if (r.status !== 0) throw new Error(r.stderr);
        return { stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
      },
      rig.repoRoot,
      7,
      "lean-7",
      head,
    );
    const r = await rig.verb(["7", "--adopt", ref]);
    check(
      r.code === 10 && r.walk.startsWith("ready:adopted"),
      `(3) the ref the handoff names is adopted (${r.code} ${r.walk})`,
    );
    check(
      r.run?.steps.find((s) => s.state === "ready")?.outcome?.adoptedHead === head,
      `(3) the record keeps the RESOLVED oid, not the ref (${String(r.run?.steps.find((s) => s.state === "ready")?.outcome?.adoptedHead)})`,
    );
  } finally {
    rig.dispose();
  }
}

// ── (4) The record: a finished adoption replays from its own log, and no start runs `direct`.
{
  // The rig carries the gate's config at the base and a runner in its bin: an ordinary start on
  // its own issue must get PAST the setup refusal to reach `direct`, and the seat that answers
  // every seat below writes nothing — the adopted rows read the commits off the disk, and a
  // builder that kept nothing falls through after the step ran, which is still the `direct` entry
  // this row asserts.
  const rig = await adoptRig({
    issue: 7,
    workJson: JSON.stringify({
      version: 1,
      verify: {
        roster: "lean-row-runner {report} {dir}",
        test: "lean-row-runner {file}",
        testDir: "tests",
        testGlob: "test_*.py",
      },
    }),
    baseFiles: { "tests/test_base.py": "def test_base():\n    assert True\n" },
  });
  installRowRunner(rig);
  try {
    const first = await rig.verb(["7", "--adopt", rig.adoptedHead]);
    check(first.walk.includes("ready:adopted"), `(4 setup) first run adopted (${first.walk})`);
    const again = await rig.verb(["7"]);
    check(
      again.code === first.code && again.walk === first.walk,
      `(4) the replay answers from the record (${again.code} "${again.walk}" vs "${first.walk}")`,
    );
    check(!again.walk.includes("direct"), "(4) and the replay never grew a direct entry");
    check(rig.wtHead() === rig.adoptedHead, "(4) the head still stands after the replay");
    // A plain start WITHOUT --adopt on an issue of its own runs the ordinary walk — adoption is an
    // entry the caller asks for, never a default — and the ordinary walk's log holds the `direct`
    // entry the adopted walk never grows. The result is checked, not discarded: the walk itself is
    // the assertion, and a start that died before `direct` must fail this row.
    const plain = await rig.verb(["8"]);
    check(
      plain.walk.includes("direct"),
      `(4) a start without --adopt runs the ordinary walk, direct and all (${plain.code} "${plain.walk}")`,
    );
  } finally {
    rig.dispose();
  }
}

// ── (5)–(7): the adopted head through the PRODUCTION certificate (#3041).
//
// One rig drives the whole read path: the real `directProofReview` over a scratch tree and a seat
// that answers the review grammar, the real `gatherCertificate`/`certify` over the run's own reads,
// and the real ci and land handlers against the fake forge. No certificate in these rows is
// hand-built: the row never touches `CertificateFacts` or `certify` — only the run's record and the
// forge's own state answer.

/** The project's committed gate config: the roster the gate runs, and the row's runner as its bin.
 *  The report is the whole word `{report}`, and the template stays non-pytest: the derived roster
 *  hands a non-pytest runner pytest's `--junitxml` flag, and the gate's roster leg refuses a
 *  non-pytest derived bin before the runner is ever asked, so the row states `verify.roster`. */
const GATE_WORK_JSON = JSON.stringify({
  version: 1,
  // The run may merge: land's permission reads this same committed config (a refusal is what row
  // (5) would otherwise record — a permission, not the certificate).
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

/** The seat's whole reply: the grammar's last word alone. */
const CLEAN_PROOF_REPLY = "REVIEW: DONE";

/**
 * The proof seat: the child the review dispatches answers the grammar with no finding, and EVERY
 * other seat's kickoff gets recorded — so a row that asserts no builder was dispatched can tell
 * the review's own child (whose prompt the proof grammar fills) from a builder (whose prompt names
 * neither). The rows never build a certificate: only this seat, the gate and the forge answer them.
 */
function installProofSeat(rig: Awaited<ReturnType<typeof adoptRig>>): string {
  const seat = join(dirname(rig.piStub), "pi-proof-seat");
  const line = JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text: CLEAN_PROOF_REPLY }] }],
  });
  writeFileSync(
    seat,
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
      line,
      "PROOF_SEAT_EOF",
      "while IFS= read -r LINE; do :; done",
      "",
    ].join("\n"),
  );
  chmodSync(seat, 0o755);
  return seat;
}

/** The land rows run with direct landing on, stated by the row and cleared by it — never inherited. */
const LAND_ON = { PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" };

/**
 * The row's runner, answering the gate template committed at the base: every suite file it is
 * handed passes, and it writes the JUNIT report the gate reads — bytes the runner wrote, not a
 * harness verdict. In the rig's own bin, where the run's project commands look for it.
 */
function installRowRunner(rig: Awaited<ReturnType<typeof adoptRig>>): void {
  const runner = join(dirname(rig.piStub), "lean-row-runner");
  writeFileSync(
    runner,
    [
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
      '    cases="$cases<testcase classname=\"$n\" name=\"test_$n\"/>"',
      '  done',
      "done",
      'printf \'<testsuite>%s</testsuite>\n\' "$cases" > "$report"',
      "exit 0",
      "",
    ].join("\n"),
  );
  chmodSync(runner, 0o755);
}

/**
 * One adopted head that can earn the merge: the base commit carries the gate's config and a
 * passing suite (so the review's gate can execute real evidence at the adopted head), and the
 * adopted commits ride on it — the same shape the other rows adopt, so `base..head` still touches
 * no gate file and the head still descends from the base.
 */
async function gateRig(): Promise<Awaited<ReturnType<typeof adoptRig>>> {
  const rig = await adoptRig({
    issue: 7,
    commits: ["src/retry.ts", "src/backoff.ts"],
    workJson: GATE_WORK_JSON,
    // A suite file PER adopted commit: a roster whose head run passed nothing is a refusal no
    // gate can certify on, and the base must hold the same files for the roster's base arm to
    // be able to name them green there. The names the runner prints are derived from these paths,
    // so the two commits holding the same list is also what makes head and base rosters agree.
    baseFiles: {
      "tests/test_base.py": "def test_base():\n    assert True\n",
      "tests/test_retry.py": "def test_retry():\n    assert True\n",
      "tests/test_backoff.py": "def test_backoff():\n    assert True\n",
    },
  });
  installRowRunner(rig);
  installProofSeat(rig);
  return rig;
}

// ── (5) The adopted head earns the merge through the real certify().
{
  const rig = await gateRig();
  try {
    // The seat is the run's own review child's binary: a reply the real parser reads, dispatched
    // by the real proof review and billed under its own label. Nothing here builds a certificate:
    // only the run's own gate, review and forge can answer this row.
    installProofSeat(rig);
    const seat = join(dirname(rig.piStub), "pi-proof-seat");
    const r = await driveAdoptedReview(rig, seat);
    check(
      r.cert !== undefined,
      `(5) the review recorded a certificate (${JSON.stringify(r).slice(0, 200)})`,
    );
    check(
      r.cert?.causes.length === 0,
      `(5) the production certify() sealed a clean certificate for the adopted head (${JSON.stringify(r.cert?.causes)})`,
    );
    check(
      r.cert?.head === rig.adoptedHead && r.cert?.shas.direct === rig.adoptedHead,
      `(5) the certificate covers the adopted head and names it as the run's direct sha (${String(r.cert?.head)?.slice(0, 12)} / ${String(r.cert?.shas?.direct)?.slice(0, 12)} vs ${rig.adoptedHead.slice(0, 12)})`,
    );
    check(
      r.merged && r.mergedAt === rig.adoptedHead,
      `(5) the fake forge merged at the adopted commit (${JSON.stringify({ merged: r.merged, mergedAt: r.mergedAt })})`,
    );
    check(
      r.landState === "landed",
      `(5) the run ended landed (${JSON.stringify(r)})`,
    );
    check(
      !r.walk.includes("direct"),
      `(5) and no direct step entered the log (${r.walk})`,
    );
  } finally {
    delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    rig.dispose();
  }
}

/** What the row asserts on, and the row's own verdict: the review's record, the walk, the forge. */
interface AdoptReviewEvidence {
  walk: string;
  cert?: { causes: string[]; head: string | null; shas: Record<string, string | null> };
  merged: boolean;
  mergedAt?: string;
  landState?: string;
  handbackCause?: string;
}

/**
 * Drive one adopted run through the WHOLE review path — the real proof review over a scratch tree,
 * the real `certify()` over the run's own reads, the real ci and land handlers over the fake
 * forge — and answer what the row asserts on. `seat` replaces the review child's binary; the rows
 * never touch a `CertificateFacts`: only the run's record and the forge's own state answer.
 */
async function driveAdoptedReview(
  rig: Awaited<ReturnType<typeof adoptRig>>,
  seat = rig.piStub,
): Promise<AdoptReviewEvidence> {
  const r = await rig.verb(["7", "--adopt", rig.adoptedHead], {
    ...LAND_ON,
    PI_ENSEMBLE_PI_BIN: seat,
  });
  const review = r.run?.steps.find((s) => s.state === "review");
  const forge = rig.forge.read();
  const handback = [...(r.run?.steps ?? [])].reverse().find((s) => s.state === "handback");
  return {
    walk: r.walk,
    cert: review?.outcome?.directCertificate as AdoptReviewEvidence["cert"],
    merged: forge.merged,
    ...(forge.mergedAt === undefined ? {} : { mergedAt: forge.mergedAt }),
    ...(r.run?.result === undefined ? {} : { landState: r.run.result.state }),
    ...(handback?.outcome?.report === undefined
      ? {}
      : { handbackCause: String(handback.outcome.report) }),
  };
}

// ── (6) An adopted run whose forge cannot read the issue: hand back, naming the certificate's cause.
{
  const rig = await adoptRig({ issue: 7, issueFails: true });
  try {
    const got = await driveAdoptedReview(rig);
    check(
      !got.merged,
      `(6) nothing merged over an issue the forge would not answer (${JSON.stringify(got).slice(0, 200)})`,
    );
    check(
      got.cert === undefined ||
        got.cert.causes.includes("criteria-unread") ||
        (got.handbackCause ?? "").includes("criteria-unread"),
      `(6) the run names criteria-unread for the unreadable issue (${JSON.stringify({ causes: got.cert?.causes, handback: got.handbackCause?.slice(0, 200) })})`,
    );
  } finally {
    delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    rig.dispose();
  }
}

// ── (7) An adopted run whose issue carries no pi-spec block: same refusal, same named cause.
{
  const rig = await adoptRig({ issue: 7, body: "This ticket is prose all the way down." });
  try {
    const got = await driveAdoptedReview(rig);
    check(!got.merged, "(7) nothing merged over a body with no block");
    check(
      got.cert === undefined ||
        got.cert.causes.includes("criteria-unread") ||
        (got.handbackCause ?? "").includes("criteria-unread"),
      `(7) the run names criteria-unread for a body with no block (${JSON.stringify({ causes: got.cert?.causes, handback: got.handbackCause?.slice(0, 200) })})`,
    );
    check(
      (got.handbackCause ?? "").includes("adopt"),
      `(7) the adoption's own verdict stands — no-spec never downgrades an adopted ready (${got.handbackCause?.slice(0, 200)})`,
    );
  } finally {
    delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    rig.dispose();
  }
}

// ── (8) The handback of a withheld adopted certificate prints the certificate's own cause.
{
  const head = "a".repeat(40);
  const steps = [
    { key: "7:ready:0", state: "ready", outcome: { kind: "adopted", adoptedHead: head } },
    { key: "7:publish:0", state: "publish", outcome: { kind: "ok", publishedHead: head } },
    {
      key: "7:review:0",
      state: "review",
      outcome: {
        kind: "done",
        reason: "direct proof review, disclose-only",
        directCertificate: { causes: ["criteria-unread"] },
      },
    },
  ] as unknown as Step[];
  check(isAdoptedRun(steps), "(8) the log is an adopted run's");
  const saved = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
  try {
    const cause = neededFromLog(steps, head);
    check(
      cause.includes("criteria-unread"),
      `(8) the handback names the certificate's own cause (${cause.slice(0, 200)})`,
    );
  } finally {
    if (saved === undefined) delete process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
    else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = saved;
  }
}

process.exit(failures());
