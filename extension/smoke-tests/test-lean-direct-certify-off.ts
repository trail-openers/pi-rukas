#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-certify-off — `PI_ENSEMBLE_LEAN_DIRECT_CERTIFY`, its two arms side by side.
 *
 *  - (R) only the literal `0` turns it off; off, a direct green certifies no head and a `verify` green
 *    certifies as it does on;
 *  - (P) `publish` still pushes the head as a draft, whose body claims no direct green and tabulates no
 *    `command` criterion the direct gate ran;
 *  - (T) the acceptance table prints no result, the PR comment and the handback name no direct green;
 *  - (G) with `PI_ENSEMBLE_LEAN_DIRECT_REVIEW=0` the review entry guard refuses the head by the
 *    no-gate-certified sentence before any child, and admits it with this switch on.
 */
import { rmSync } from "node:fs";
import {
  NO_GREEN_VERIFY_CELL,
  certification,
  directGreenAt,
  directGreenOf,
  noGateCertified,
} from "../src/lean-certified-head.ts";
import { directUnverifiedReason } from "../src/lean-direct-review-switch.ts";
import { acceptanceComment } from "../src/lean/review-acceptance.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { withEnv } from "./lib/env-scope.ts";
import { direct } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ROOTS, defaultSpec, runPublish } from "./lib/lean-publish-fixture.ts";
import { logFor } from "./lib/lean-publish-log.ts";
import { BRANCH, cleanupRoots, result } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const H = "a".repeat(40);
const CERTIFY = "PI_ENSEMBLE_LEAN_DIRECT_CERTIFY";
const directVerify = {
  verdict: "green" as const,
  reason: "every leg that ran passed",
  commandCriteria: { AC2: "passed" },
};
const steps = logFor(1, { directVerify }, H);

for (const value of [undefined, "", "1", "false", "0"])
  await withEnv({ [CERTIFY]: value }, async () => {
    const off = value === "0";
    const gate = certification(steps, H);
    assert(
      off
        ? JSON.stringify(gate) === '{"absent":"none"}' && directGreenOf(steps) === undefined
        : "head" in gate &&
            gate.certifier === "direct" &&
            directGreenOf(steps) === directGreenAt(H),
      `(R) ${String(value)}: the direct green ${off ? "certifies nothing" : "certifies its head"}`,
    );
    const verified = certification(logFor(1, { verify: { kind: "green", head: H } }, H), H);
    assert(
      "head" in verified && verified.head === H && verified.certifier === "verify",
      `(R) ${String(value)}: a verify green certifies`,
    );
  });

const spec = {
  ...defaultSpec(),
  criteria: [
    { id: "AC1", text: "retried", verify: "test" as const },
    { id: "AC2", text: "passes", verify: "command" as const, command: "tests/x.test.sh" },
  ],
};
for (const [value, issue] of [
  [undefined, 2681],
  ["0", 2682],
] as const)
  await withEnv({ [CERTIFY]: value }, async () => {
    const on = value === undefined;
    const r = await runPublish({ issue, spec, noPush: true, directVerify });
    assert(
      r.threw === undefined && r.forge.prCreateCalls[0]?.draft === true,
      `(P) ${on ? "on" : "off"}: the head is published as a draft (${r.threw?.message ?? "ok"})`,
    );
    assert(
      r.body.includes("direct gate green at") === on &&
        r.body.includes("passed (command") === on &&
        r.body.includes("not verified (draft)"),
      `(P) ${on ? "on" : "off"}: the body ${on ? "says" : "does not say"} what the direct gate saw`,
    );
    const log = logFor(issue, { directVerify }, r.head);
    const comment = acceptanceComment(log, renderPiSpec(spec), r.head);
    assert(
      comment.includes("pass (command)") === on &&
        comment.includes(NO_GREEN_VERIFY_CELL) === !on &&
        comment.includes("direct gate green at") === on,
      `(T) ${on ? "on" : "off"}: the table ${on ? "prints" : "prints no"} result (${comment})`,
    );
    assert(
      directUnverifiedReason(log).endsWith(
        on ? directGreenAt(r.head) : "no `verify` step judged this head",
      ),
      `(T) ${on ? "on" : "off"}: the handback's reason (${directUnverifiedReason(log)})`,
    );
  });

for (const value of [undefined, "0"]) {
  const r = await direct(
    async () => result({ role: "developer", text: "" }),
    undefined,
    { fetchIssueBody: async () => renderPiSpec(spec) },
    () => {},
    () => {},
    { PI_ENSEMBLE_LEAN_DIRECT_REVIEW: "0", [CERTIFY]: value },
  );
  const refused = r.threw?.message === noGateCertified(BRANCH, r.head);
  assert(
    value === "0" ? refused && r.children === 0 : !refused && r.children > 0,
    `(G) ${String(value)}: the guard ${value === "0" ? "refuses" : "admits"} the head (${r.threw?.message}; ${String(r.children)})`,
  );
}

cleanupRoots();
for (const root of ROOTS) rmSync(root, { recursive: true, force: true });
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-certify-off");
