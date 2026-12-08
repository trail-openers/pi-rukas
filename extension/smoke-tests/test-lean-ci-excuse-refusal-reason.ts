#!/usr/bin/env bun
/**
 * A red full tier that the base excuse refused says why on `ci`'s red reason: the probe's own status, or
 * the comparison rule that refused. Without it a hand-back on a red the base also had cannot be told apart
 * from a probe that never ran.
 */
import { baselineExcuse } from "../src/lean/verify-baseline-excuse.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { cleanUp, run } from "./lib/lean-ci-recorder.ts";

const FAIL = "FAIL src/math.test.ts > adds two numbers";
const OTHER = "FAIL src/other.test.ts > a different check";
const refusal = (reason: string | undefined): string =>
  /base excuse refused: (.*)$/m.exec(reason ?? "")?.[1] ?? "";

// ── through `ci`: the reason carries the refusal ──
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${OTHER}\n`,
  });
  const why = refusal(r.outcome?.reason);
  assert(
    r.outcome?.kind === "red" && why.startsWith("the head printed a line the base did not:"),
    `a head line absent at the base is named (${why})`,
  );
  assert(why.includes(FAIL), "and the line itself is quoted");
}
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${FAIL}\n${OTHER}\n`,
  });
  const why = refusal(r.outcome?.reason);
  assert(
    why.startsWith("the base printed a line the head did not:") && why.includes(OTHER),
    `a base line absent at the head is named (${why})`,
  );
}
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${FAIL}\n`,
    baseTierExit: 2,
  });
  const why = refusal(r.outcome?.reason);
  assert(
    why === "the base exited 2 and the head exited 1",
    `a different exit code is named (${why})`,
  );
}
{
  const printed = { stdout: `${FAIL}\n`, stderr: "boom from the full tier\n" };
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${FAIL}\n`,
    baseTierFails: Object.assign(new Error("killed"), { killed: true, ...printed }),
  });
  const why = refusal(r.outcome?.reason);
  assert(
    why.startsWith("the base run was not red (unknown:") && why.includes("killed"),
    `an unobserved base probe is named with its own reason (${why})`,
  );
}
{
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: "the run stopped early\n",
    baseTierOutput: "the run stopped early\n",
  });
  const why = refusal(r.outcome?.reason);
  assert(
    why === "the head printed no failure line the classifier reads",
    `an empty failure set is named (${why})`,
  );
}

// ── the comparison's own rules, directly ──
const judge = (o: {
  head: string;
  base: string;
  headRoot?: string;
  probeRoot?: string;
}): string => {
  const r = baselineExcuse({
    tierName: "full",
    cmd: "tier",
    baseSha: "a".repeat(40),
    probe: { status: "red" },
    headStream: o.head,
    baseStream: o.base,
    headRoot: o.headRoot ?? "/var/tmp/why-head",
    probeRoot: o.probeRoot ?? "/var/tmp/why-base",
    bothWays: true,
  });
  return r.kind === "refused" ? r.why : "excused";
};
assert(
  judge({ head: `${FAIL}\n`, base: `${FAIL}\n`, probeRoot: "/var/tmp/why-head" }) ===
    "the base probe ran in the run's own tree",
  "the same tree is named",
);
assert(
  judge({ head: `${FAIL}\n`, base: "Error: Cannot find module 'x'\n" }) ===
    "the base run's red is a missing dependency, not the commit's",
  "a missing-dependency base is named",
);
assert(
  judge({ head: `${FAIL} \u0007\n`, base: `${FAIL} \u0007\n` }) ===
    "a failure line carries a control character",
  "a control character is named",
);
assert(
  judge({ head: `${"x".repeat(9000)}\n${FAIL}\n`, base: `${"x".repeat(9000)}\n${FAIL}\n` }) ===
    "a line is longer than the comparison window",
  "an over-window line is named",
);

cleanUp();
process.exit(exit);
