import { landDeps } from "../../src/lean/land-deps.ts";
import type { Outcome } from "../../src/lean/state.ts";
/**
 * lib/lean-merge-permission-rig — one `land` step whose merge permission is the thing that differs (#2676).
 *
 * Every row is the production `landOutcome` over a fake forge (`lean-land-review-rig.ts`) with a complete
 * review and a green CI, so the permission is the one thing that differs and "did it merge" is read off the
 * forge. The judge is a stub that counts its calls: no model is called.
 */
import type { makeAssert } from "./lean-engine-fixtures.ts";
import { type LandRig, landRig } from "./lean-land-review-rig.ts";
import { BRANCH, git } from "./lean-review-fixtures.ts";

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
  before?: (rig: LandRig) => void;
}

/** One landing: the caller's value and the judge's, and what the forge and the step said. */
export async function drive(forge: Forge, c: Case) {
  const judged: string[] = [];
  const rig = await landRig({
    forge,
    workJson: c.workJson === undefined ? json({}) : c.workJson,
    ...(c.base === undefined ? {} : { base: c.base }),
    ...(c.change === undefined ? {} : { change: c.change }),
  });
  c.before?.(rig);
  const outcome: Outcome = await rig.land({
    ...(c.caller === undefined ? {} : { callerMerge: c.caller }),
    deps: {
      ...landDeps(),
      paused: async () => ({ paused: false, why: "no open merge-paused issue" }),
      judge: () => async (prompt: string) => {
        judged.push(prompt);
        return (c.judge ?? (() => Promise.reject(new Error("no judge in this row"))))(prompt);
      },
    },
  });
  return { rig, judged, outcome, f: rig.forge.read() };
}

export type Row = [name: string, c: Case, lands: boolean, judged: number, why: RegExp];
export const md = (text: string) => ({ "AGENTS.md": `# Rules\n\n${text}\n` });

/** Drive every row on both forges, and judge each the same way. */
export async function driveRows(
  assert: ReturnType<typeof makeAssert>["assert"],
  rows: Row[],
): Promise<void> {
  for (const forge of ["github", "gitlab"] as Forge[])
    for (const [name, c, lands, asked, why] of rows) {
      const label = `${forge}, ${name}`;
      const { rig, judged, outcome, f } = await drive(forge, c);
      assert(
        f.merged === lands,
        `${label}: ${lands ? "merged" : "not merged"} (${outcome.reason} ${JSON.stringify(outcome.kind)})`,
      );
      assert(
        judged.length === asked,
        `${label}: the judge was asked ${asked} time(s) (${judged.length})`,
      );
      assert(
        why.test(outcome.reason ?? ""),
        `${label}: the record names the source (${outcome.reason})`,
      );
      const unasked =
        asked === 0 && ("AGENTS.md" in (c.base ?? {}) || "CLAUDE.md" in (c.base ?? {}));
      if (lands) {
        assert(
          /prose not consulted/.test(outcome.reason ?? "") === unasked,
          `${label}: "prose not consulted" exactly when a document stood there unread (${outcome.reason})`,
        );
        assert(
          f.mergedAt === git(rig.origin, "rev-parse", `refs/heads/${BRANCH}`),
          `${label}: pinned to the reviewed head`,
        );
      } else {
        assert(
          /author/.test(name) || /a person merges/.test(outcome.reason ?? ""),
          `${label}: the reason says a person merges this PR (${outcome.reason})`,
        );
        assert(
          !f.draft && why.test(outcome.reason ?? ""),
          `${label}: the PR stays ready and the reason says why (${outcome.reason})`,
        );
      }
    }
}
