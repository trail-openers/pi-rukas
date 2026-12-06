/**
 * smoke-tests/test-lean-direct-certificate-same-run — the shadow certificate on a real review step (#2676).
 *
 * A real repo and a real proof review, only the children stubbed:
 *  - (T) each gate file in the range withholds, and an unreadable range withholds;
 *  - (N) a review that throws, and an ordinary run, carry no certificate;
 *  - (I) the invariant: the whole run, with the certificate and with the step as it was before it, ends in
 *    the same state for the same reason, with the same steps, children, handback and git calls but for the
 *    two local reads, on a clean head, a disclosed one, a fixed one and an incomplete one.
 */
import { certify } from "../src/lean-direct-certificate.ts";
import type { DirectCertificate } from "../src/lean-direct-certificate.ts";
import { directProofReview } from "../src/lean-direct-proof-review.ts";
import { runLean } from "../src/lean/engine.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { certifiedReview as reviewOutcome } from "../src/lean-direct-certificate-read.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { B_FINDING, G_FINDING } from "./lib/lean-direct-proof-fix-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import {
  type Ctx,
  B,
  G,
  fixAdd,
  gated,
  type Case,
  run,
  certOf,
  row,
} from "./lib/lean-direct-certificate-run-rig.ts";

const { assert, failures } = makeAssert();

// (T) the gate files, committed on the direct head before the review.
const onHead =
  (file: string) =>
  (ctx: Ctx): void => {
    const wt = `${ctx.repoRoot}/.worktrees/lean-7`;
    put(wt, file, "x\n");
    git(wt, "add", "-f", file);
    git(wt, "commit", "-qm", "feat: touch");
    git(wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
    const head = git(wt, "rev-parse", "HEAD");
    for (const s of ctx.steps) {
      if (s.state === "direct" && s.outcome) s.outcome.directHead = head;
      if (s.state === "publish" && s.outcome) s.outcome.publishedHead = head;
    }
    gated()(ctx);
  };
for (const file of [
  ".pi/work.json",
  ".github/workflows/ci.yml",
  "CODEOWNERS",
  "docs/CODEOWNERS",
  "agents.json",
  ".gitmodules",
  "AGENTS.md",
  "pkg/CLAUDE.md",
])
  await row(
    assert,
    `T ${file}`,
    { onCtx: onHead(file) },
    "touches-gate-file",
    (d) => d.gateFiles?.join() === file,
  );
await row(assert, "T an ordinary file", { onCtx: onHead("src/agents.ts") }, "");

{
  // The certificate's own read of the range fails.
  const r = await run({
    step: async (ctx, deps) => {
      const exec: typeof deps.exec = async (cmd, o) => {
        if (o?.argv?.includes("--no-renames")) throw new Error("git died");
        return deps.exec(cmd, o);
      };
      return { outcome: await reviewOutcome(ctx, { ...deps, exec }) };
    },
  });
  const d = certOf(r);
  assert(
    r.outcome?.kind === "done" && d?.causes.join() === "touched-files-unread",
    `(T) an unreadable range withholds and fails nothing (${JSON.stringify(d?.causes)})`,
  );
}

// (N) no certificate.
{
  const threw = await run({
    over: {
      dispatch: async () => {
        throw new Error("no child");
      },
    },
  });
  assert(
    threw.threw !== undefined && threw.outcome === undefined,
    `(N) a throw is still a throw (${threw.outcome?.kind})`,
  );
  const ordinary = await run({
    onCtx: (ctx) => {
      const head = ctx.steps.find((s) => s.state === "direct")?.outcome?.directHead;
      ctx.steps.push({
        key: "7:verify:0",
        state: "verify",
        startedAt: 1,
        outcome: { kind: "green", ...(head === undefined ? {} : { verifiedHead: head }) },
      });
    },
  });
  // The ordinary route has no review left: its refusal names why, and it carries no certificate.
  assert(
    ordinary.outcome === undefined && /not direct-only/.test(ordinary.threw?.message ?? ""),
    `(N) an ordinary run is refused by name and carries none (${ordinary.threw?.message})`,
  );
}

// (I) with the certificate and without it.
async function whole(c: Case, shadow: boolean) {
  let seen: unknown;
  let hold: DirectCertificate | undefined;
  const calls: string[] = [];
  const r = await run({
    ...c,
    step: async (ctx, deps) => {
      const spied = {
        ...deps,
        exec: ((cmd, o) => {
          calls.push(`${cmd} ${(o?.argv ?? []).join(" ")} @${String(o?.cwd)}`);
          return deps.exec(cmd, o);
        }) as typeof deps.exec,
      };
      const of = (state: string) => async () => {
        const o = ctx.steps.find((s) => s.state === state)?.outcome;
        if (o === undefined) throw new Error(`no ${state} step`);
        return o;
      };
      let body = "";
      const end = await runLean({
        repoRoot: ctx.repoRoot,
        issue: ctx.issue,
        seed: { version: "test", baseSha: ctx.run.baseSha, branch: BRANCH, directFirst: true },
        now: () => 1,
        handlers: {
          ready: async () => ({ kind: "ok" }),
          direct: of("direct"),
          publish: of("publish"),
          review: async (h) => {
            if (shadow) return reviewOutcome(h, spied);
            const before = await directProofReview(h, spied);
            if (before === undefined) throw new Error("not the proof review's run");
            return before;
          },
          handback: (h) =>
            handbackOutcome(h, async (_r, _i, b) => {
              body = b;
            }),
        },
      });
      const steps = end.run.steps.map((s) => {
        const { directCertificate, ...outcome } = s.outcome ?? { kind: "none" };
        hold ??= directCertificate;
        return { ...s, outcome };
      });
      seen = { code: end.code, state: end.state, run: { ...end.run, steps }, body };
      return {};
    },
  });
  // Two runs are two repos: their shas, temp paths and timings are the only things that may differ.
  const names = new Map<string, string>();
  const same = (text: string): string =>
    text
      .replaceAll(r.repoRoot, "<repo>")
      .replace(/\b[0-9a-f]{40}\b/g, (s) => {
        const short = s.slice(0, 12);
        if (!names.has(short)) names.set(short, `<sha${String(names.size)}>`);
        return names.get(short) ?? s;
      })
      .replace(/\b[0-9a-f]{12}\b/g, (s) => names.get(s) ?? s);
  return {
    hold,
    seen: same(JSON.stringify(seen, null, 1)),
    children: r.children,
    calls: calls.map(same),
    moved: !r.sameHead,
  };
}
for (const [tag, c, moved] of [
  ["clean", {}, false],
  ["disclosed", { checks: G, findings: G_FINDING.replace("LOW", "HIGH") }, false],
  ["fixed", { checks: B, findings: B_FINDING, fixers: [fixAdd] }, true],
  ["incomplete", { reply: { ok: false, exitCode: 1 } }, false],
] as [string, Case, boolean][]) {
  const [on, off] = [await whole(c, true), await whole(c, false)];
  const lines = off.seen.split("\n");
  const at = on.seen.split("\n").findIndex((l, i) => l !== lines[i]);
  assert(on.hold !== undefined && off.hold === undefined, `(I ${tag}) one run has the record`);
  assert(
    on.seen === off.seen,
    `(I ${tag}) the run, its steps and its handback are the same (${on.seen.split("\n")[at]} | ${lines[at]})`,
  );
  assert(on.children === off.children && on.moved === moved && off.moved === moved, `(I ${tag})`);
  const extra = on.calls.length - off.calls.length;
  const tail = on.calls.slice(off.calls.length).join("\n");
  assert(
    extra === 2 && /rev-parse HEAD @.*\n.*diff --name-only/.test(tail),
    `(I ${tag}) two local reads are the only new calls (${String(extra)}: ${tail})`,
  );
  assert(
    on.calls.slice(0, off.calls.length).join("\n") === off.calls.join("\n"),
    `(I ${tag}) every other call is the same, in order`,
  );
  assert(
    JSON.stringify(on.hold) === JSON.stringify(on.hold && certify(factsOnly(on.hold))),
    `(I ${tag}) the record is the rule over its own facts`,
  );
}

function factsOnly(d: DirectCertificate) {
  const { schema, certified, withheldOnlyByUnproven, causes, shasEqual, seal, ...facts } = d;
  return facts;
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-certificate-same-run");
