#!/usr/bin/env bun
/**
 * lens-review-residuals: the findings go to the branch's pull request of this repository, by the rule of
 * `lean/own-pr.ts`, and to none when the list holds no such one or does not say.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { postLensResidualDisclosure } from "../src/lens-review-residuals.ts";
import type { LensReviewSummary } from "../src/lens-review.ts";
import { commandOf } from "./lib/argv-shell.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const B = "feature/x";
const summary = {
  verdict: "ISSUES_FOUND",
  totalFindings: 1,
  bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 1, LOW: 0 },
  lenses: [],
  findings: [
    { severity: "MEDIUM", path: "src/a.ts", line: 1, title: "a finding", lens: "SIMPLICITY" },
  ],
} as unknown as LensReviewSummary;

/** One list row in the forge's own words; `from`: is it from another repository, or not said. */
const row = (forge: string, number: number, from: boolean | undefined) =>
  forge === "github"
    ? { number, state: "OPEN", headRefName: B, isCrossRepository: from }
    : {
        iid: number,
        state: "opened",
        source_branch: B,
        source_project_id: 9,
        target_project_id: from === undefined ? undefined : from ? 8 : 9,
      };

const dir = mkdtempSync(path.join(tmpdir(), "pi-residuals-own-"));
const before = process.env.PI_ENSEMBLE_FORGE;
for (const forge of ["github", "gitlab"]) {
  process.env.PI_ENSEMBLE_FORGE = forge;
  for (const [name, rows, want, why] of [
    [
      "another repository's first",
      [
        [41, true],
        [12, false],
      ],
      "12",
      /^$/,
    ],
    ["none at all", [], "", /no open PR\/MR for branch/],
    [
      "another repository's alone",
      [[41, true]],
      "",
      /comes from another repository; if it is yours, run the review again with its number in `pr`/,
    ],
    [
      "one the forge does not say",
      [[41, undefined]],
      "",
      /did not say which repository PR #41 is from/,
    ],
  ] as [string, [number, boolean | undefined][], string, RegExp][]) {
    const calls: string[] = [];
    const execFn = async (cmd: string, o?: { argv?: string[] }): Promise<{ stdout: string }> => {
      const c = commandOf(cmd, o);
      calls.push(c);
      const answer = (v: unknown) => ({ stdout: JSON.stringify(v) });
      if (/(pr|mr) list/.test(c)) return answer(rows.map(([n, from]) => row(forge, n, from)));
      if (c.includes("pr view")) return answer({ headRefName: B, baseRefName: "main" });
      if (c.includes("mr view")) return answer({ source_branch: B, target_branch: "main" });
      if (c.includes("remote.")) return { stdout: "git@github.com:o/r.git\n" };
      if (c.includes("git remote")) return { stdout: "origin\n" };
      if (c.includes("symbolic-ref")) return { stdout: "origin/main\n" };
      if (c.includes("merge-base")) return { stdout: "mb0000\n" };
      if (c.includes("patch-id")) return { stdout: "p42 0000" };
      return { stdout: "" };
    };
    const note = await postLensResidualDisclosure({
      summary,
      branch: B,
      cwd: dir,
      execFn: execFn as never,
    });
    const to = calls
      .filter((c) => /pr comment|\/notes/.test(c))
      .map((c) => /comment (\d+)|merge_requests\/(\d+)\/notes/.exec(c));
    const numbers = [...new Set(to.map((m) => m?.[1] ?? m?.[2] ?? "unread"))].join(",");
    assert(
      numbers === want && why.test(note),
      `${forge}, ${name}: posted on "${numbers}" (${note})`,
    );
  }
}
if (before === undefined) delete process.env.PI_ENSEMBLE_FORGE;
else process.env.PI_ENSEMBLE_FORGE = before;
rmSync(dir, { recursive: true, force: true });
process.exit(failures());
