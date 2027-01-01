/**
 * lib/lean-own-pr-source-rows: whole runs whose recorded pull request is from elsewhere by the time `land` asks.
 * Two runs a call, so that each test file ends well inside the time limit of CI.
 */
import type { makeAssert } from "./lean-engine-fixtures.ts";
import { direct, seen } from "./lean-ready-pr-rig.ts";

/** `late` is what the forge answers from `land`'s own read on; `why` is what the comment has to say. */
export async function sourceRows(
  assert: ReturnType<typeof makeAssert>["assert"],
  name: string,
  late: Record<string, unknown>,
  why: RegExp,
  /** How the comment's last line, the address of the PR, reads. */
  address: RegExp,
): Promise<void> {
  for (const blocked of [false, true]) {
    const r = await direct({
      env: { PI_ENSEMBLE_LEAN_MERGE: "never" },
      patch: {
        late,
        row: blocked ? { mergeStateStatus: "BLOCKED" } : {},
        branchRow: {
          protected: true,
          protection: { required_status_checks: { contexts: ["ci"] } },
        },
        rules: [{ type: "pull_request" }],
      },
    });
    assert(
      /ci:green land:refused/.test(r.got.walk) &&
        r.got.issue.cap === undefined &&
        r.got.issue.prState !== "ready" &&
        why.test(r.forge.comments.at(-1) ?? ""),
      `${name}${blocked ? ", blocked" : ""}: the merge is refused, and the comment says why (${seen(r)})`,
    );
    const labelled = r.forge.calls
      .filter((c) => c.includes("--add-label"))
      .map((c) => c.slice(1, 4).join(" "));
    assert(
      labelled.join() === "issue edit 7" && address.test(r.forge.comments.at(-1) ?? ""),
      `${name}${blocked ? ", blocked" : ""}: the issue has the label and the PR has not (${labelled.join()}; ${seen(r)})`,
    );
  }
}
