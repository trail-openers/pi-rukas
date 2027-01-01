#!/usr/bin/env bun
/** Headless /plan confirm re-scrubs the exact shown session bytes. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readSession, sessionProvenance, writeSession } from "../src/headless/plan-session.ts";
import { setPlanDispatch } from "../src/plan-driver.ts";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { setPlanGitStateFn } from "../src/plan-investigation-cache.ts";
import { runVerb } from "./headless-verb-harness.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";
import {
  FILING_ROOT,
  GAP_HIGH,
  forgeStub,
  installCountingDispatch,
  installForgeStub,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
} from "./plan-test-stubs.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "plan-public-text-headless-"));
const home = path.join(root, "home", "dev");
const sessions = path.join(root, "sessions");
mkdirSync(home, { recursive: true });
mkdirSync(sessions, { recursive: true });
const repoRoot = await FILING_ROOT;

installOfflineVipuneStub();
installForgeStub();
installNoPlanCacheStub();
installCountingDispatch(GAP_HIGH);

try {
  await withEnv({ HOME: home, PI_ENSEMBLE_PLAN_SESSION_DIR: sessions }, async () => {
    const descriptor = `fix ${home}/retry`;
    const shown = await runVerb("plan", [descriptor, "--start", "--json"], repoRoot);
    const id = String((shown.doc.session as { id?: string }).id ?? "");
    assert(shown.code === 12 && id !== "", "headless start shows a plan");
    const session = await readSession(sessions, id);
    if (typeof session !== "object" || !session.shown) throw new Error("shown session missing");
    // Changing shown bytes invalidates their digest; confirm must not file the
    // scrubbed replacement under the old authorization.
    const rawTitle = `${session.shown.title} ${home}/title`;
    const rawSpec = session.shown.spec.replace('"problem": "', `"problem": "${home}/retry`);
    assert(rawSpec.includes(home), "the shown fixture puts the home spelling inside the pi-spec JSON");
    const digest = reviewedDigestOf(rawTitle, rawSpec, { provenance: sessionProvenance(id) });
    await writeSession(sessions, {
      ...session,
      shown: { ...session.shown, title: rawTitle, spec: rawSpec, digest },
    });
    forgeStub.created.length = 0;
    const confirmed = await runVerb("plan", ["--resume", id, "--confirm", "--json"], repoRoot);
    const error = confirmed.doc.error as { code?: string } | undefined;
    assert(
      confirmed.code === 40 &&
        error?.code === "shown-plan-changed" &&
        forgeStub.created.length === 0,
      "headless confirm does not file changed bytes under the shown raw digest",
    );

    const originalFile = path.join(root, "original.txt");
    writeFileSync(originalFile, `request ${home}/notes`);
    const originalStart = await runVerb(
      "plan",
      [descriptor, "--start", "--original", originalFile, "--json"],
      repoRoot,
    );
    const originalId = String((originalStart.doc.session as { id?: string }).id ?? "");
    assert(originalStart.code === 12 && originalId !== "", "headless start with an original shows");
    forgeStub.created.length = 0;
    const originalConfirmed = await runVerb(
      "plan",
      ["--resume", originalId, "--confirm", "--json"],
      repoRoot,
    );
    const originalFiled = forgeStub.created[0];
    assert(
      originalConfirmed.code === 0 &&
        originalFiled &&
        !originalFiled.body.includes(home),
      "headless confirm keeps the scrubbed original digest and filed bytes in sync",
    );

    const refusedStart = await runVerb("plan", [descriptor, "--start", "--json"], repoRoot);
    const refusedId = String((refusedStart.doc.session as { id?: string }).id ?? "");
    const refusedSession = await readSession(sessions, refusedId);
    if (typeof refusedSession !== "object" || !refusedSession.shown)
      throw new Error("refusal session missing");
    const marker = `<!-- pi-rukas:provenance v1 run=${home} -->`;
    const refusedSpec = `${refusedSession.shown.spec}\n${marker}`;
    const refusedDigest = reviewedDigestOf(refusedSession.shown.title, refusedSpec, {
      provenance: sessionProvenance(refusedId),
    });
    await writeSession(sessions, {
      ...refusedSession,
      shown: { ...refusedSession.shown, spec: refusedSpec, digest: refusedDigest },
    });
    forgeStub.created.length = 0;
    const refused = await runVerb("plan", ["--resume", refusedId, "--confirm", "--json"], repoRoot);
    const failure = refused.doc.failure as { reason?: string; detail?: string } | undefined;
    assert(
      refused.code === 40 &&
        failure?.reason === "home-path-in-public-text" &&
        forgeStub.created.length === 0,
      "headless residual provenance home spelling refuses before filing",
    );
    assert(
      !(failure?.detail ?? "").includes(home),
      "headless refusal detail does not quote the path",
    );
  });
} finally {
  setPlanDispatch(null);
  setPlanForge(null);
  setPlanGitStateFn(null);
  rmSync(root, { recursive: true, force: true });
}

process.exit(exit);
