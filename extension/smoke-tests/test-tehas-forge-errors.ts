#!/usr/bin/env bun
/**
 * test-tehas-forge-errors.ts — the tehas backend's failure matrix.
 *
 * The native face signals a failure twice — the exit code (a summary) and the
 * envelope's `error.kind`/`detail` (the answer) — and both routes are pinned
 * here: the rejected-exec route (what `execp` raises on a non-zero exit, with
 * the envelope on stdout) and the resolved-exec route (an envelope that says
 * `ok:false` on exit 0). One case per exit: 0 ok-but-refused-by-envelope,
 * 1 not-found / conflict(head-moved) / refused, 2 unread (never empty),
 * 4 signed-out, 64 usage, 69 retryable (unavailable, not sent), 74
 * read-before-retry (unavailable, maybe sent), 75 spent (ciWatch keeps
 * waiting, ciRun says retry after), 77 forbidden, 78 not backed by this
 * forge — and a watch on any NON-spent refusal rejects with it on the first
 * poll rather than waiting out the cap. The contract major is the one field
 * that decides whether anything below it can be trusted: a foreign major is
 * a refusal that names it, never a parse.
 *
 * Run: cd extension && bun run smoke-tests/test-tehas-forge-errors.ts
 */
import type { ForgeDetection } from "../src/forge-detect.ts";
import { createTehasForge } from "../src/forge-tehas.ts";
import { ghDetection } from "./forge-fixtures.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";
import { mkTehasExec, tehasFailText, tehasOkText } from "./lib/tehas-fake-forge.ts";

const det: ForgeDetection = { ...ghDetection("acme", "widget"), backend: "tehas" };
const OID = "a".repeat(40);

/**
 * The documented head-pin refusal grammar: a HEAD token beside a mismatch
 * word (or a head/commit-mismatch phrase) AND a pin sentence naming
 * `match-head-commit`/`--sha`. Used when the merge driver's classifier is
 * not present in this tree; when it is, the import below takes over.
 */
function headPinGrammar(message: string): boolean {
  const headNearMismatch =
    /\bhead(?:_?(?:ref_)?oid|_sha)?(?![a-z0-9_])/i.test(message) &&
    /does not match|no longer match|mismatch|changed|moved/i.test(message);
  const namedHead = /mismatched head|\bhead commit\b|(?:sha|commit) mismatch/i.test(message);
  return (
    (headNearMismatch || namedHead) &&
    /match-head-commit|--sha|head_?(?:ref_)?oid|head_sha/i.test(message)
  );
}

let isHeadPinRefusal: (message: string) => boolean = headPinGrammar;
{
  // The merge driver's classifier when this tree carries it — imported by a
  // variable specifier so the check stands up the moment the module lands.
  const spec = "../src/work-driver-merged-pin.ts";
  try {
    const mod = (await import(spec)) as { isHeadPinRefusal?: unknown };
    if (typeof mod.isHeadPinRefusal === "function") {
      isHeadPinRefusal = mod.isHeadPinRefusal as (message: string) => boolean;
    }
  } catch {
    // absent: the local grammar above is the same documented rule.
  }
}

async function refused(fn: () => Promise<unknown>): Promise<Error & Record<string, unknown>> {
  try {
    const value = await fn();
    throw new Error(`expected a refusal, got ${JSON.stringify(value)}`);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("expected a refusal")) throw e;
    if (e instanceof Error) return e as Error & Record<string, unknown>;
    throw new Error(`refusal was not an Error: ${String(e)}`);
  }
}

/**
 * One forge over one failing row. `visibility` is stubbed private so the
 * public gate never sends the default resolver's `gh` lookup through the
 * failing exec under test — the gate itself is the gh/glab adapter's path.
 */
function forgeOver(rows: Parameters<typeof mkTehasExec>[0]): ReturnType<typeof createTehasForge> {
  return createTehasForge(det, { execFn: mkTehasExec(rows).fn, visibility: async () => true });
}

async function main(): Promise<void> {
  console.log("tehas failure matrix: one case per exit");

  await check("exit 1 not-found: a refusal whose message says 'not found'", async () => {
    const err = await refused(() =>
      forgeOver({
        "blueprint view 7": {
          code: 1,
          stdout: tehasFailText("not-found", undefined, "no such blueprint"),
        },
      }).issueView(7),
    );
    assert(err.kind === "not-found", `kind: ${String(err.kind)}`);
    assert(err.message.includes("not found"), `sentence: ${err.message.slice(0, 100)}`);
    assert(err.exitCode === 1, `exitCode carried: ${String(err.exitCode)}`);
  });

  await check("exit 1 conflict(head-moved) on a merge reads as the head-pin refusal", async () => {
    const err = await refused(() =>
      forgeOver({
        "change merge 17": {
          code: 1,
          stdout: tehasFailText("conflict", "head-moved", "the head moved"),
        },
      }).prMerge(17, OID),
    );
    assert(
      err.kind === "conflict" && err.detail === "head-moved",
      `kind/detail: ${String(err.kind)}/${String(err.detail)}`,
    );
    assert(
      isHeadPinRefusal(err.message) === true,
      `the merge drivers classify it as a pin refusal, not already-merged: ${err.message.slice(0, 160)}`,
    );
    assert(
      err.message.includes("--match-head-commit"),
      `names the pin flag: ${err.message.slice(0, 160)}`,
    );
    assert(!/already been merged/i.test(err.message), "never collapses into the merged tolerance");
  });

  await check("exit 1 refused(not-mergeable) keeps kind and detail", async () => {
    const err = await refused(() =>
      forgeOver({
        "change merge 17": {
          code: 1,
          stdout: tehasFailText("refused", "not-mergeable", "checks pending"),
        },
      }).prMerge(17, OID),
    );
    assert(
      err.kind === "refused" && err.detail === "not-mergeable",
      `kind/detail: ${String(err.kind)}/${String(err.detail)}`,
    );
    assert(
      err.message.includes("not-mergeable"),
      `detail in the sentence: ${err.message.slice(0, 120)}`,
    );
  });

  await check("exit 2 unread is a refusal, never an empty list", async () => {
    const err = await refused(() =>
      forgeOver({
        "ticket recent": { code: 2, stdout: tehasFailText("unread", "cut", "list past its limit") },
      }).issueList(),
    );
    assert(err.kind === "unread", `kind: ${String(err.kind)}`);
    assert(err.message.includes("never read as empty"), `sentence: ${err.message.slice(0, 140)}`);
  });

  await check(
    "exit 0 with an ok:false envelope fails the same way as the rejection route",
    async () => {
      const err = await refused(() =>
        forgeOver({
          "change checks 17": { stdout: tehasFailText("conflict", "at-merge") },
        }).prChecks(17),
      );
      assert(err.kind === "conflict", `kind: ${String(err.kind)}`);
    },
  );

  await check("exit 4 signed-out answers even with no envelope", async () => {
    const err = await refused(() =>
      forgeOver({ "ticket recent": { code: 4, stderr: "sign in first" } }).issueList(),
    );
    assert(err.kind === "signed-out", `kind: ${String(err.kind)}`);
    assert(err.message.includes("sign in"), `sentence: ${err.message.slice(0, 120)}`);
    assert(err.message.includes("sign in first"), "the one stderr line rides along");
  });

  await check("exit 64 is a usage bug, not an empty answer", async () => {
    const err = await refused(() =>
      forgeOver({ "code facts": { code: 64, stderr: "unknown flag" } }).repoSettings(),
    );
    assert(
      err.kind === "usage" && err.exitCode === 64,
      `kind: ${String(err.kind)}/${String(err.exitCode)}`,
    );
  });

  await check("exit 69 names itself retryable, exit 74 names read-before-retry", async () => {
    const notSent = await refused(() =>
      forgeOver({ "blueprint create": { code: 69, stderr: "not sent" } }).issueCreate("t", "b"),
    );
    assert(
      notSent.kind === "unavailable" && notSent.message.includes("safe to retry"),
      `69 kind/sentence: ${String(notSent.kind)} / ${notSent.message.slice(0, 140)}`,
    );
    const maybeSent = await refused(() =>
      forgeOver({ "blueprint create": { code: 74, stderr: "connection dropped" } }).issueCreate(
        "t",
        "b",
      ),
    );
    assert(
      maybeSent.kind === "unavailable" &&
        maybeSent.message.includes("read the forge back before retrying"),
      `74 kind/sentence: ${String(maybeSent.kind)} / ${maybeSent.message.slice(0, 160)}`,
    );
  });

  await check("exit 75 spent: ciRun surfaces retry-after, ciWatch KEEPS WAITING", async () => {
    const spent = tehasFailText("spent", "rate", "quota exhausted");
    const runErr = await refused(() =>
      forgeOver({ "run view 901": { code: 75, stdout: spent } }).ciRun(901),
    );
    assert(
      runErr.kind === "spent" && runErr.message.includes("retry after"),
      `ciRun: ${runErr.message.slice(0, 120)}`,
    );
    const { fn } = mkTehasExec({ "run view 901": { code: 75, stdout: spent } });
    const forge = createTehasForge(det, { execFn: fn });
    let clock = 0;
    let sleeps = 0;
    const watched = await forge.ciWatch(901, {
      pollMs: 1000,
      timeoutMs: 3000,
      now: () => clock,
      sleep: async (ms) => {
        sleeps += 1;
        clock += ms;
      },
    });
    assert(
      watched.timedOut === true && watched.terminal === false,
      `watch: ${JSON.stringify(watched)}`,
    );
    assert(
      sleeps >= 2,
      `a spent answer keeps the watch polling, it does not fail it: sleeps=${String(sleeps)}`,
    );
  });

  await check(
    "ciWatch REJECTS a non-spent refusal (exit 4 signed-out) on the first poll, never waits out the cap",
    async () => {
      const { fn } = mkTehasExec({ "run view 901": { code: 4, stderr: "sign in first" } });
      const forge = createTehasForge(det, { execFn: fn });
      let clock = 0;
      let sleeps = 0;
      const err = await refused(() =>
        forge.ciWatch(901, {
          pollMs: 1000,
          timeoutMs: 30_000,
          now: () => clock,
          sleep: async (ms) => {
            sleeps += 1;
            clock += ms;
          },
        }),
      );
      assert(
        err.kind === "signed-out" && err.exitCode === 4,
        `the watch rejects with the refusal: ${String(err.kind)}/${String(err.exitCode)} ${err.message.slice(0, 120)}`,
      );
      assert(
        sleeps === 0 && clock === 0,
        `rejected on the first poll, not polled toward the cap: sleeps=${String(sleeps)} clock=${String(clock)}`,
      );
    },
  );

  await check("exit 77 forbidden names the read-only/scope/other-project meanings", async () => {
    const err = await refused(() =>
      forgeOver({ "change comment 17": { code: 77, stderr: "read-only" } }).prComment(17, "b"),
    );
    assert(err.kind === "forbidden" && err.exitCode === 77, `kind: ${String(err.kind)}`);
    assert(err.message.includes("read-only instance"), `sentence: ${err.message.slice(0, 140)}`);
  });

  await check(
    "exit 78 (and refused(unsupported)) is a NAMED 'not backed by this forge' refusal — ciRunLog today",
    async () => {
      const byCode = await refused(() =>
        forgeOver({ "run log 901": { code: 78, stderr: "verb not backed" } }).ciRunLog(901),
      );
      assert(byCode.kind === "unsupported", `kind: ${String(byCode.kind)}`);
      assert(
        byCode.message.includes("not backed by this forge"),
        `sentence: ${byCode.message.slice(0, 140)}`,
      );
      const byEnvelope = await refused(() =>
        forgeOver({
          "run log 901": { stdout: tehasFailText("refused", "unsupported", "log is not backed") },
        }).ciRunLog(901),
      );
      assert(
        byEnvelope.message.includes("not backed by this forge"),
        `envelope route: ${byEnvelope.message.slice(0, 140)}`,
      );
    },
  );

  await check(
    "own comments: --mine unsupported (78) falls back to by_me, and silence on ownership reads as NOT mine",
    async () => {
      const { fn, calls } = mkTehasExec({
        "blueprint comments 42 --mine": {
          code: 78,
          stdout: tehasFailText("refused", "unsupported"),
        },
        "blueprint comments 42": {
          stdout: tehasOkText({
            comments: [
              { id: 1, body: "mine", by_me: true },
              { id: 2, body: "theirs", by_me: false },
              { id: 3, body: "unnamed ownership" },
            ],
          }),
        },
      });
      const bodies = await createTehasForge(det, { execFn: fn }).ownIssueComments(42);
      assert(
        bodies.join("|") === "mine",
        `only by_me===true is claimed: ${JSON.stringify(bodies)}`,
      );
      assert(
        calls.some((c) => !c.includes("--mine")),
        "fell back to the full thread",
      );
    },
  );

  await check("a foreign contract major is refused by NAME, never parsed", async () => {
    const err = await refused(() =>
      forgeOver({
        "change view 17": { stdout: tehasOkText({ number: 1, state: "OPEN" }, { forge: "2.0" }) },
      }).prView(17),
    );
    assert(err.kind === "unread", `kind: ${String(err.kind)}`);
    assert(
      err.message.includes("unsupported contract major"),
      `sentence: ${err.message.slice(0, 140)}`,
    );
    assert(err.message.includes("major 1"), "names the majors this backend speaks");
  });

  await check(
    "unparsable, array-shaped and ok-less stdout are all unread refusals, never empty values",
    async () => {
      for (const [name, stdout] of [
        ["garbage", "tehas-forge: panic at 0x0"],
        ["array", "[1,2,3]"],
        ["no-ok", '{"forge":"1.0","data":{}}'],
      ] as const) {
        const err = await refused(() => forgeOver({ "ticket recent": { stdout } }).issueList());
        assert(err.kind === "unread", `${name} → unread, got ${String(err.kind)}`);
      }
    },
  );

  await check(
    "mergeReadiness is fail-closed on every unreadable half and on an unmappable merge_state",
    async () => {
      const good = { checks: [{ name: "ci", state: "SUCCESS", bucket: "pass" }] };
      const clean = await forgeOver({
        "change view 17": {
          stdout: tehasOkText({ number: 17, state: "OPEN", merge_state: "clean" }),
        },
        "change checks 17": { stdout: tehasOkText(good) },
      }).mergeReadiness(17);
      assert(clean.ok === true && clean.readiness === "CLEAN", `clean: ${JSON.stringify(clean)}`);
      assert(clean.ok === true && clean.checks.length === 1, "checks ride out with the verdict");
      const blocked = await forgeOver({
        "change view 17": {
          stdout: tehasOkText({ number: 17, state: "OPEN", merge_state: "blocked" }),
        },
        "change checks 17": { stdout: tehasOkText(good) },
      }).mergeReadiness(17);
      assert(
        blocked.ok === false && blocked.reason.includes("cannot map"),
        `unmappable: ${JSON.stringify(blocked)}`,
      );
      const unreadView = await forgeOver({
        "change view 17": { code: 2, stdout: tehasFailText("unread", "cut") },
      }).mergeReadiness(17);
      assert(
        unreadView.ok === false && unreadView.reason.includes("unread"),
        `unread view: ${JSON.stringify(unreadView)}`,
      );
      assert(unreadView.checks.length === 0, "a half-read readiness carries no checks");
      const unreadChecks = await forgeOver({
        "change view 17": {
          stdout: tehasOkText({ number: 17, state: "OPEN", merge_state: "clean" }),
        },
        "change checks 17": { code: 2, stdout: tehasFailText("unread", "cut") },
      }).mergeReadiness(17);
      assert(
        unreadChecks.ok === false && unreadChecks.reason.includes("unread"),
        `unread checks: ${JSON.stringify(unreadChecks)}`,
      );
    },
  );

  forgeExitCode("tehas failure matrix OK");
}

void main();
