#!/usr/bin/env bun
/** Headless plan confirm re-scrubs shown bytes and redacts home-path refusals. */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Forge } from "../src/forge.ts";
import { readSession, sessionProvenance, writeSession } from "../src/headless/plan-session.ts";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";
import {
  DESC,
  DUP_NONE,
  FILING_ROOT,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  setPlanDispatch,
} from "./plan-test-stubs.ts";

const { assert, state } = makeAssert();
installNoPlanCacheStub();
installOfflineVipuneStub();
const dir = await mkdtemp(path.join(os.tmpdir(), "plan-hygiene-sessions-"));
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = dir;
const home = await mkdtemp(path.join(os.tmpdir(), "plan-hygiene-home-"));
const previousHome = process.env.HOME;
process.env.HOME = home;
let angleText = "the tool registers";
setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
  const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
  if (spec.role === "adversarial-developer")
    return Promise.resolve({ ...base, role: spec.role, text: "VERDICT: READY" });
  if (spec.prompt.includes("DUPLICATE RISK CHECK"))
    return Promise.resolve({ ...base, role: "explore", text: DUP_NONE });
  return Promise.resolve({
    ...base,
    role: "explore",
    text: `reference ${home}/notes`,
    toolUses: [
      {
        name: "report_plan_item",
        arguments: { kind: "acceptance-criterion", text: angleText, angle: "x" },
      },
    ],
  });
}) as never);
const created: { title: string; body: string }[] = [];
const forge = {
  issueCreate: (title: string, body: string) => {
    created.push({ title, body });
    return Promise.resolve({ url: "https://github.com/test/test/issues/7", number: 7 });
  },
  issueSearch: () => Promise.resolve([]),
  issueView: (n: number) =>
    Promise.resolve({
      number: n,
      title: "",
      body: "",
      url: `https://github.com/test/test/issues/${n}`,
    }),
};
setPlanForge(() => Promise.resolve(forge as unknown as Forge));

async function start(): Promise<{ id: string; title: string; spec: string; code: number }> {
  const result = await runVerb("plan", [DESC, "--start", "--json"], await FILING_ROOT);
  const session = result.doc.session as { id?: string } | undefined;
  return {
    id: session?.id ?? "",
    title: String(result.doc.title),
    spec: String(result.doc.spec),
    code: result.code,
  };
}

const first = await start();
assert(
  first.code === 12 && !first.title.includes(home) && !first.spec.includes(home),
  "the headless dry run shows scrubbed bytes",
);
const session = await readSession(dir, first.id);
if (typeof session === "object" && session.shown) {
  const rawTitle = first.title.replaceAll("<home>", home);
  const rawSpec = first.spec.replaceAll("<home>", home);
  await writeSession(dir, {
    ...session,
    shown: {
      ...session.shown,
      title: rawTitle,
      spec: rawSpec,
      digest: reviewedDigestOf(rawTitle, rawSpec, { provenance: sessionProvenance(first.id) }),
    },
  });
}
const confirmed = await runVerb(
  "plan",
  ["--resume", first.id, "--confirm", "--json"],
  await FILING_ROOT,
);
assert(confirmed.code === 0 && created.length === 1, "headless confirm files once");
assert(
  created[0]?.title === first.title && created[0]?.body === first.spec,
  "headless confirm re-scrubs the shown bytes before filing",
);

angleText = "the tool registers";
created.length = 0;
const second = await start();
const secondSession = await readSession(dir, second.id);
if (typeof secondSession === "object" && secondSession.shown) {
  const rawSpec = `${second.spec}\n<!-- pi-rukas:provenance v1 run=${home} -->`;
  await writeSession(dir, {
    ...secondSession,
    shown: {
      ...secondSession.shown,
      spec: rawSpec,
      digest: reviewedDigestOf(second.title, rawSpec, { provenance: sessionProvenance(second.id) }),
    },
  });
}
const refused = await runVerb(
  "plan",
  ["--resume", second.id, "--confirm", "--json"],
  await FILING_ROOT,
);
const failure = refused.doc.failure as { reason?: string; detail?: string } | undefined;
assert(
  refused.doc.status === "policy-skip" && failure?.reason === "home-path-in-public-text",
  "headless confirm renders a policy skip for a residual home spelling",
);
assert(
  !String(failure?.detail ?? "").includes(home) && created.length === 0,
  "the headless refusal detail is path-free and files nothing",
);

if (previousHome === undefined) Reflect.deleteProperty(process.env, "HOME");
else process.env.HOME = previousHome;
await rm(dir, { recursive: true, force: true });
await rm(home, { recursive: true, force: true });
process.exit(state.exit);
