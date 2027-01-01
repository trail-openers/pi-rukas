#!/usr/bin/env bun
/**
 * A red full tier that the base excuse refused says why on `ci`'s red reason: the probe's own status, or
 * the comparison rule that refused. Without it a hand-back on a red the base also had cannot be told apart
 * from a probe that never ran.
 */
import { baselineExcuse } from "../src/lean/verify-baseline-excuse.ts";
import { RED_REASON_CLIP } from "../src/lean/verify-deps.ts";
import { FAILURE_LINE_SCAN_MAX } from "../src/work-driver-verify-failures.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { cleanUp, run } from "./lib/lean-ci-recorder.ts";

const FAIL = "FAIL src/math.test.ts > adds two numbers";
const OTHER = "FAIL src/other.test.ts > a different check";
const refusal = (reason: string | undefined): string =>
  /base excuse refused: (.*)$/m.exec(reason ?? "")?.[1] ?? "";
const REFUSAL_MARKER = "base excuse refused: ";
// oneLine slices to max and then adds its ellipsis, so the quoted why has one extra character.
const EXCUSE_WHY_CHARS = 400;
const LONG_BASE_LINE = `not ok 1 - checkout ${"x".repeat(FAILURE_LINE_SCAN_MAX - 128)} variant\talpha`;
const LONG_COMMON_LINE = `not ok 2 - checkout ${"z".repeat(FAILURE_LINE_SCAN_MAX - 128)} variant common`;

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

// ── both refusal-reason bounds, through the recorder ──
assert(
  LONG_BASE_LINE.length > 8_000 &&
    LONG_BASE_LINE.length <= FAILURE_LINE_SCAN_MAX &&
    LONG_COMMON_LINE.length <= FAILURE_LINE_SCAN_MAX,
  "(bounded why) the fixtures are about 8 KiB and inside the comparison window",
);
{
  // The long line is on the base only, so the head tier's own reason stays short and this row
  // isolates the quoted why's one-line and EXCUSE_WHY_CHARS bounds.
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${FAIL}\n`,
    baseTierOutput: `${FAIL}\n${LONG_BASE_LINE}\n`,
  });
  const reason = r.outcome?.reason ?? "";
  const at = reason.indexOf(REFUSAL_MARKER);
  const appended = at < 0 ? "" : reason.slice(at + REFUSAL_MARKER.length);
  const line = at < 0 ? "" : reason.slice(at);
  assert(r.outcome?.kind === "red" && at >= 0, "(bounded why) the refusal marker survives");
  assert(
    appended.startsWith("the base printed a line the head did not:"),
    "(bounded why) the refusal quotes the differing base line",
  );
  assert(
    !/[\n\r\t\u2028\u2029\u0085]/.test(appended),
    "(bounded why) the quoted refusal is one line even when the source contains a control character",
  );
  assert(
    line.length <= REFUSAL_MARKER.length + EXCUSE_WHY_CHARS + 1,
    `(bounded why) the appended line is at most EXCUSE_WHY_CHARS plus the marker and ellipsis (${String(line.length)} chars)`,
  );
}
{
  // A chatty head tier already fills RED_REASON_CLIP. The base-only long line then forces the
  // refusal through the second clip, whose tail must retain the marker inside the exact bound.
  const many = Array.from({ length: 400 }, (_, i) => `line ${String(i)} of a chatty suite`).join(
    "\n",
  );
  const r = await run({
    full: "tier",
    tierExit: 1,
    tierStdout: `${many}\n${LONG_COMMON_LINE}\nend of the chatty suite\n`,
    baseTierOutput: `${many}\n${LONG_COMMON_LINE}\n${LONG_BASE_LINE}\nend of the chatty suite\n`,
  });
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "red" && reason.includes(REFUSAL_MARKER),
    "(bounded composed reason) the refusal marker survives the composed clip",
  );
  assert(
    reason.length === RED_REASON_CLIP,
    `(bounded composed reason) the persisted reason is exactly RED_REASON_CLIP (${String(reason.length)} chars)`,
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
