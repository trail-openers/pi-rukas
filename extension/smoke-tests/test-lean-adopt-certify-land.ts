#!/usr/bin/env bun
/**
 * #3041 — the adopted head earns the merge through the PRODUCTION certificate, end to end.
 *
 * Each scenario drives one `work-lean --adopt` through the real proof review, the real
 * `certify()` over the run's own reads, and the real ci and land handlers over the fake forge
 * (`PI_ENSEMBLE_LEAN_DIRECT_LAND` set explicitly by the driver, never inherited), in its own
 * child `bun` process over its own scratch repo (lib/lean-adopt-land.ts): a row that asserts
 * what ONE adopted run earned is graded on that run's record and forge alone — no certificate
 * in any row here is hand-built, and no row shares a process with another.
 *
 *   (1) a clean certificate: `certify()` seals causes [] with the adopted head named as the
 *       run's direct sha, the fake forge merged at the adopted commit, the run ended landed,
 *       and the walk never grew a `direct` entry;
 *   (2) an adopted run whose forge cannot read its issue hands back naming the certificate's
 *       own cause, and nothing merges;
 *   (3) an adopted run whose issue body carries no `pi-spec` block does the same — and the
 *       adoption's own verdict stands: a missing block never downgrades an adopted ready;
 *   (4) the adopted commit is a MERGE of the base's newer tip into the pull request's old head,
 *       already on origin under an open pull request: publish reuses that pull request, the
 *       review runs, and the merge commit lands.
 */
import { assertAdoptLand, driveAdoptLand } from "./lib/lean-adopt-land.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SELF = "test-lean-adopt-certify-land.ts";
const check = (cond: boolean, msg: string): void => assert(cond, `${SELF}: ${msg}`);

// ── (1) The adopted head earns the merge through the real certify().
{
  const got = driveAdoptLand({});
  assertAdoptLand(got, assert, "(1)");
  check(
    got.cert?.causes.length === 0,
    `(1) the production certify() sealed a clean certificate for the adopted head (${JSON.stringify(got.cert?.causes)})`,
  );
  check(
    got.cert?.head === got.adoptedHead && got.cert?.shas.direct === got.adoptedHead,
    `(1) the certificate covers the adopted head and names it as the run's direct sha (${String(got.cert?.head)?.slice(0, 12)} / ${String(got.cert?.shas?.direct)?.slice(0, 12)} vs ${String(got.adoptedHead).slice(0, 12)})`,
  );
  check(
    got.merged && got.mergedAt === got.adoptedHead,
    `(1) the fake forge merged at the adopted commit (${JSON.stringify({ merged: got.merged, mergedAt: got.mergedAt })})`,
  );
  check(got.landState === "landed", `(1) the run ended landed (${JSON.stringify(got).slice(0, 200)})`);
  check(
    got.prompts === 0,
    `(1) no builder child was bought for the adopted head (${String(got.prompts)})`,
  );
}

// ── (2) An adopted run whose forge cannot read the issue: hand back, naming the certificate's cause.
{
  const got = driveAdoptLand({ issueFails: true });
  check(
    !got.merged,
    `(2) nothing merged over an issue the forge would not answer (${JSON.stringify(got).slice(0, 200)})`,
  );
  check(
    (got.handbackCause ?? "").includes("could not read the issue"),
    `(2) the run names the issue read it could not make (${JSON.stringify({ causes: got.cert?.causes, handback: got.handbackCause?.slice(0, 120), walk: got.walk })})`,
  );
}

// ── (3) An adopted run whose issue carries no pi-spec block: same refusal, and the adoption's own
// verdict still stands on the record — a body the run cannot read is no verdict on the work.
{
  const got = driveAdoptLand({ body: "This ticket is prose all the way down." });
  check(
    !got.merged,
    `(3) nothing merged over a body with no block (${JSON.stringify(got).slice(0, 160)})`,
  );
  check(
    (got.handbackCause ?? "").includes("no pi-spec"),
    `(3) the run names the body with no block it could not read (${JSON.stringify({ causes: got.cert?.causes, handback: got.handbackCause?.slice(0, 120), walk: got.walk })})`,
  );
  check(
    got.walk.startsWith("ready:adopted"),
    `(3) the adoption's own verdict stands — no-spec never downgrades an adopted ready (${got.walk})`,
  );
}

// ── (4) A merge commit a host made for an open pull request that conflicted.
{
  const got = driveAdoptLand({ mergedOpenPr: true });
  assertAdoptLand(got, assert, "(4)");
  check(
    got.created === 0 && got.walk.includes("publish:ok"),
    `(4) publish reused the open pull request (${String(got.created)} created; ${got.walk})`,
  );
  check(
    got.cert?.causes.length === 0 && got.mergedAt === got.adoptedHead && got.landState === "landed",
    `(4) the merge commit earned the certificate and landed (${JSON.stringify(got).slice(0, 300)})`,
  );
}

process.exit(failures());
