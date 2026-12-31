#!/usr/bin/env bun
/**
 * Phase 0b — deterministic under-specification precheck (plan-precheck.ts).
 *
 * The literature's top spec defect (under-specification) used to be
 * discovered LAST, by the LLM gap gate, after the full investigation
 * fan-out. The precheck routes the strongest-signal case BEFORE any
 * dispatch: descriptor under the word floor AND zero code identifiers AND
 * no context param → targeted questions, zero dispatches, seconds not
 * minutes. All three signals must be absent — a legitimately terse
 * descriptor that names code, or arrives with context, is never blocked.
 */

import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runPlanPipeline, setPlanDispatch } from "../src/plan-driver.ts";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { planPublicTextRefusal } from "../src/plan-public-hygiene.ts";
import { PRECHECK_WORD_FLOOR, precheckDescriptor } from "../src/plan-precheck.ts";
import { renderPlanResult } from "../src/plan-report.ts";
import { withEnv } from "./lib/env-scope.ts";
import { leaks, term } from "./lib/hygiene-denylist-fixture.ts";
import { installOfflineVipuneStub, installNoPlanCacheStub } from "./plan-test-stubs.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ------------------------------------------------------------------- units

{
  const thin = precheckDescriptor("bug", "fix login bug", undefined);
  assert(!thin.ok, "thin bug descriptor (3 words, no code id, no context) fires");
  assert(thin.questions.length === 3, `three targeted questions (got ${thin.questions.length})`);
  assert(
    thin.questions.some((q) => /observed wrong behaviour/.test(q)),
    "bug type gets the observed-vs-expected question",
  );

  const thinFeature = precheckDescriptor("feature", "add dark mode", undefined);
  assert(!thinFeature.ok, "thin feature descriptor fires");
  assert(
    thinFeature.questions.some((q) => /observable behaviour or outcome/.test(q)),
    "non-bug types get the expected-outcome question",
  );

  const withCode = precheckDescriptor("bug", "fix plan-tool.ts", undefined);
  assert(withCode.ok, "a code identifier grounds the investigation — never blocked");

  const withContext = precheckDescriptor("bug", "fix login bug", "the OAuth callback 500s");
  assert(withContext.ok, "a context param grounds the investigation — never blocked");

  const longEnough = precheckDescriptor(
    "feature",
    "add retry handling to the provider backoff path",
    undefined,
  );
  assert(longEnough.ok, `>= ${PRECHECK_WORD_FLOOR} words passes without code ids or context`);

  const whitespaceContext = precheckDescriptor("bug", "fix login bug", "   \n  ");
  assert(!whitespaceContext.ok, "whitespace-only context does not count as context");
}

// -------------------------------------------------- pipeline: zero dispatch

// Per-clone cache isolated (no real git common dir under the repo).
installOfflineVipuneStub();
installNoPlanCacheStub();
{
  let dispatches = 0;
  setPlanDispatch((() => {
    dispatches++;
    return Promise.resolve({
      role: "explore",
      ok: true,
      text: "",
      toolUses: [],
      ms: 1,
      exitCode: 0,
    });
  }) as never);

  const r = await runPlanPipeline(
    { registerTool: () => {} } as never,
    { descriptor: "fix login bug", dryRun: true },
    process.cwd(),
  );

  assert(dispatches === 0, `precheck fires BEFORE any dispatch (got ${dispatches} dispatches)`);
  assert(r.filed === false, "nothing filed");
  assert(
    r.filingFailure?.reason === "needs-clarification",
    `discriminated reason needs-clarification (got ${r.filingFailure?.reason})`,
  );
  assert(
    /too thin to ground an investigation/.test(r.spec) && /re-run start_plan_driver/.test(r.spec),
    "the spec text explains and says how to proceed",
  );
  assert(
    /Which code area/.test(r.spec),
    "the targeted questions are in the operator-visible spec text",
  );
  assert(
    (r.timings ?? []).some((t) => t.phase === "total"),
    "timings present even on the precheck early return",
  );

  setPlanDispatch(null);
}

// ---------------------------------------------------------- public hygiene

const hygieneRepo = await mkdtemp(path.join(os.tmpdir(), "plan-precheck-hygiene-"));
const hygieneBin = path.join(hygieneRepo, "bin");
await mkdir(path.join(hygieneRepo, ".git"), { recursive: true });
await mkdir(hygieneBin, { recursive: true });
const hygieneGitMarker = path.join(hygieneRepo, "git-called");
const hygieneGit = path.join(hygieneBin, "git");
await writeFile(hygieneGit, `#!/bin/sh\nprintf called > ${JSON.stringify(hygieneGitMarker)}\n`);
await chmod(hygieneGit, 0o755);
const hygieneEnv = {
  PI_ENSEMBLE_PUBLIC_DENYLIST: path.join(hygieneRepo, "absent-denylist"),
  PI_ENSEMBLE_PUBLIC_HYGIENE: "1",
  PI_ENSEMBLE_PLAN_CACHE: undefined,
  PATH: `${hygieneBin}:${process.env.PATH ?? ""}`,
};

await withEnv(hygieneEnv, async () => {
  resetDenylistCacheForTests();
  for (const surface of ["descriptor", "context"] as const) {
    let dispatches = 0;
    setPlanDispatch((() => {
      dispatches++;
      return Promise.resolve({ role: "explore", ok: true, text: "", toolUses: [], ms: 1, exitCode: 0 });
    }) as never);
    const descriptor =
      surface === "descriptor"
        ? `fix the plan driver in extension/src/plan-driver.ts with enough detail ${term(1)}`
        : "fix the plan driver in extension/src/plan-driver.ts with enough detail";
    const context = surface === "context" ? `operator context ${term(1)}` : undefined;
    const r = await runPlanPipeline(
      { registerTool: () => {} } as never,
      { descriptor, context, dryRun: true },
      hygieneRepo,
    );
    assert(dispatches === 0, `${surface}: public hygiene refusal starts zero children`);
    assert(
      r.filingFailure?.reason === "public-hygiene-refused",
      `${surface}: discriminated public-hygiene-refused reason`,
    );
    assert(
      String(r.filingFailure?.detail).includes(surface) &&
        String(r.filingFailure?.detail).includes("private network address"),
      `${surface}: refusal names the text and rule`,
    );
    leaks(r.spec, `${surface}: plan refusal`);
    leaks(String(r.filingFailure?.detail), `${surface}: failure detail`);
    const rendered = renderPlanResult(r, true);
    assert(
      rendered.includes("Not filed (by policy)") && !rendered.includes("Filing did not complete"),
      `${surface}: report renders a policy skip`,
    );
    leaks(rendered, `${surface}: rendered refusal`);
  }
  assert(!existsSync(hygieneGitMarker), "pipeline: no git command ran before hygiene refusal");
  setPlanDispatch(null);
});

await withEnv({ ...hygieneEnv, PI_ENSEMBLE_PUBLIC_HYGIENE: "0" }, async () => {
  resetDenylistCacheForTests();
  assert(
    planPublicTextRefusal(`descriptor ${term(1)}`, `context ${term(1)}`) === undefined,
    "the public hygiene off switch disables both plan-input targets",
  );
});

await withEnv({ ...hygieneEnv, PI_ENSEMBLE_PUBLIC_DENYLIST: hygieneRepo }, async () => {
  resetDenylistCacheForTests();
  const refusal = planPublicTextRefusal(`descriptor ${term(1)}`, undefined);
  assert(
    refusal?.refusal.includes("private network address") === true,
    "an unreadable denylist does not hide the private IPv4 rule",
  );
  const crossTarget = planPublicTextRefusal("clean descriptor", `context ${term(1)}`);
  assert(
    crossTarget?.surface === "context" &&
      crossTarget.refusal.includes("private network address"),
    "an unreadable denylist on the descriptor does not hide a context private IPv4",
  );
  leaks(refusal?.refusal ?? "", "unreadable denylist: plan refusal");
  leaks(crossTarget?.refusal ?? "", "cross-target unreadable denylist: plan refusal");
});

await withEnv({ ...hygieneEnv, PI_ENSEMBLE_PUBLIC_HYGIENE: "1" }, async () => {
  resetDenylistCacheForTests();
  const mixed = planPublicTextRefusal(`/home/alice/project ${term(1)}`, undefined, {
    state: "absent",
  });
  assert(
    mixed?.refusal.includes("private network address") === true,
    "a home path does not mask the private IPv4 rule",
  );
  const nonString = planPublicTextRefusal("clean descriptor", [term(1)], { state: "absent" });
  assert(
    nonString?.surface === "context" && nonString.refusal.includes("private network address"),
    "a non-string stored context is scanned before the pipeline starts",
  );
  leaks(mixed?.refusal ?? "", "mixed category: plan refusal");
  leaks(nonString?.refusal ?? "", "non-string context: plan refusal");
});

const listedDenylist = path.join(hygieneRepo, "listed-denylist");
await writeFile(listedDenylist, `${term(1)}\n`);
await withEnv({ ...hygieneEnv, PI_ENSEMBLE_PUBLIC_DENYLIST: listedDenylist }, async () => {
  resetDenylistCacheForTests();
  const refusal = planPublicTextRefusal("clean descriptor", `context ${term(1)}`);
  assert(
    refusal?.surface === "context" && refusal.refusal.includes("private network address"),
    "a denylist hit does not hide the private IPv4 rule",
  );
  leaks(refusal?.refusal ?? "", "listed denylist: plan refusal");
});

assert(
  planPublicTextRefusal("documentation 192.0.2.10 and clock 10.1:30", undefined, {
    state: "absent",
  }) === undefined,
  "documentation ranges and clock-time shapes remain exempt",
);

await rm(hygieneRepo, { recursive: true, force: true });
console.log(`\nexit ${exit}`);
process.exit(exit);
