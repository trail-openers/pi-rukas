/**
 * lib/lean-merge-permission-rig — one run whose merge permission is the thing that differs (#2676).
 *
 * Every row is a real run over the production handlers and a fake forge (`lean-land-review-rig.ts`)
 * with a complete review and a green CI, so the permission is the one thing that differs and "did it
 * merge" is read off the forge. The judge is a stub that counts its calls: no model is called.
 */
import { landDeps } from "../../src/lean/land-deps.ts";
import { landOutcome } from "../../src/lean/land.ts";
import { leanIssueResult } from "../../src/headless/work-lean-result.ts";
import type { HandlerCtx } from "../../src/lean/engine.ts";
import { reviewOutcome } from "../../src/lean/review.ts";
import type { Outcome } from "../../src/lean/state.ts";
import { makeAssert } from "./lean-engine-fixtures.ts";
import { type LandRig, landRig, walk } from "./lean-land-review-rig.ts";
import { BRANCH, depsWith, git } from "./lean-review-fixtures.ts";

export type Forge = "github" | "gitlab";
export type Caller = "allowed" | "never";
export type Answer = { verdict: string; quote?: string; sourceFile?: string };
export type Judge = (prompt: string) => Promise<{ toolUses: unknown[] } | undefined>;

export const YES = "Agents may squash-merge a PR to main once CI is green.";
export const NO = "Agents must never merge a PR to main.";
export const says =
  (a: Answer): Judge =>
  async () => ({ toolUses: [{ name: "report_policy", arguments: a }] });
export const granting = says({ verdict: "permitted", quote: YES, sourceFile: "AGENTS.md" });
export const forbidding = says({ verdict: "forbidden", quote: NO, sourceFile: "AGENTS.md" });
export const json = (over: object): string =>
  JSON.stringify({ version: 1, verify: { full: "true" }, ...over });

export interface Case {
  caller?: Caller;
  /** `null`: no `.pi/work.json` at all. Default: one that says nothing about merging. */
  workJson?: string | null;
  base?: Record<string, string>;
  change?: Record<string, string>;
  judge?: Judge;
  /** Runs when the landing is about to start, over the repository the step reads. */
  before?: (rig: LandRig, ctx: HandlerCtx) => void;
  directFirst?: boolean;
}

export async function rigFor(forge: Forge, c: Case): Promise<{ rig: LandRig; judged: string[] }> {
  const review = (ctx: HandlerCtx): Promise<Outcome> => reviewOutcome(ctx, depsWith({}));
  const rig = await landRig({
    forge,
    review,
    workJson: c.workJson === undefined ? json({}) : c.workJson,
    ...(c.base === undefined ? {} : { base: c.base }),
    ...(c.change === undefined ? {} : { change: c.change }),
  });
  // The project's own CI tier comes from `.pi/work.json`, which half of these rows do not have.
  rig.handlers.ci = async () => ({ kind: "green", reason: "scripted" });
  const judged: string[] = [];
  rig.handlers.land = async (ctx) => {
    c.before?.(rig, ctx);
    return landOutcome(ctx, {
      ...landDeps(),
      judge: () => async (prompt: string) => {
        judged.push(prompt);
        return (c.judge ?? (() => Promise.reject(new Error("no judge in this row"))))(prompt);
      },
    });
  };
  return { rig, judged };
}

export async function drive(forge: Forge, c: Case) {
  const { rig, judged } = await rigFor(forge, c);
  const r = await rig.drive({
    ...(c.caller === undefined ? {} : { callerMerge: c.caller }),
    ...(c.directFirst === true ? { directFirst: true } : {}),
  });
  const f = rig.forge.read();
  const doc = leanIssueResult(r.run, r.code) as unknown as Record<string, unknown> & {
    mergePermission?: { caller: string; land?: string };
    failure?: { message?: string };
  };
  return { rig, judged, r, f, doc, said: f.comments.at(-1) ?? "" };
}

export type Row = [name: string, c: Case, lands: boolean, judged: number, why: RegExp];
export const md = (text: string) => ({ "AGENTS.md": `# Rules\n\n${text}\n` });

/** Drive every row on both forges, and judge each the same way. */
export async function driveRows(assert: ReturnType<typeof makeAssert>["assert"], rows: Row[]): Promise<void> {
  for (const forge of ["github", "gitlab"] as Forge[])
    for (const [name, c, lands, asked, why] of rows) {
      const label = `${forge}, ${name}`;
      const { rig, judged, r, f, doc, said } = await drive(forge, c);
      const land = r.run.steps.find((s) => s.state === "land")?.outcome;
      assert(f.merged === lands, `${label}: ${lands ? "merged" : "not merged"} (${land?.reason} ${walk(r.run)})`);
      assert(judged.length === asked, `${label}: the judge was asked ${asked} time(s) (${judged.length})`);
      assert(why.test(land?.reason ?? ""), `${label}: the record names the source (${land?.reason})`);
      assert(
        why.test(doc.mergePermission?.land ?? "") &&
          doc.mergePermission?.caller === (c.caller ?? "not stated"),
        `${label}: the result names the source and the caller's value (${JSON.stringify(doc.mergePermission)})`,
      );
      const unasked = asked === 0 && ("AGENTS.md" in (c.base ?? {}) || "CLAUDE.md" in (c.base ?? {}));
      if (lands) {
        assert(
          /prose not consulted/.test(land?.reason ?? "") === unasked,
          `${label}: "prose not consulted" exactly when a document stood there unread (${land?.reason})`,
        );
        assert(
          r.state === "landed" && f.mergedAt === git(rig.origin, "rev-parse", `refs/heads/${BRANCH}`),
          `${label}: landed, pinned to the reviewed head (${r.state})`,
        );
      } else {
        const told = [land?.reason, doc.mergePermission?.land, doc.failure?.message, said];
        assert(
          /author/.test(name) ||
            told.every((t) => /a person merges/.test(t ?? "") && !/start the run/.test(t ?? "")),
          `${label}: the record, the result and the comment say a person merges this PR (${JSON.stringify(told)})`,
        );
        assert(
          r.code === 10 && !f.draft && (why.test(said) || /author/.test(name)) && why.test(doc.failure?.message ?? ""),
          `${label}: handed back as a ready PR, the comment and the result say why (${r.code} ${f.draft} ${said.slice(0, 300)})`,
        );
      }
    }
}
