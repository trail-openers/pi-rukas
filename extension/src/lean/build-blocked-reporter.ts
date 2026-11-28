/**
 * Companion Pi extension loaded into the work-lean `build` child.
 *
 * Registers a single `report_blocked` tool with a TypeBox-validated schema, so a builder that finds its frozen
 * tests CANNOT all pass together, or finds ONE frozen test it cannot satisfy for a reason the statement
 * contradicts, has a machine action to take instead of probing until the turn ceiling kills it. The child calls
 * it once, naming the files it means and why; Pi validates the params in-process and the parent extracts every
 * call from the child's `tool_use` events (`build-blocked-extract.ts`). The wording is the parent's choice,
 * read from the environment the dispatch site stamped for this child
 * (`lean-blocked-single-claim-switch.ts`); the claim is judged the same either way, so a wider invitation
 * gives the child no new authority.
 *
 * No execution logic, and no trust: the parent does the judging — it requires every
 * named path to be in the run's frozen map and RUNS those frozen tests itself on the
 * child's tree, honouring the report only when at least one comes back red. Loaded via
 * `pi --no-skills --extension <path>` — the two flags this step's dispatch site passes in
 * `extraArgs` (`build-dispatch.ts`) on top of the shared child argv, which itself carries
 * `--no-extensions` (`buildChildArgs`); never auto-discovered.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import {
  BLOCKED_PATH_DESCRIPTION,
  blockedClaimToolDescription,
  blockedReasonDescription,
} from "../blocked-claim-invitation.ts";

/**
 * Where this file lives: the extension's source directory, so `--extension` gets
 * the real path and `statReporterPath` can preflight it before the spawn.
 * `fileURLToPath(import.meta.url)` rather than `__dirname`, which jiti does not
 * define for an ES module.
 */
export const BLOCKED_REPORTER_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "build-blocked-reporter.ts",
);

interface BlockedInput {
  conflicts: Array<{ path: string; reason: string }>;
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "report_blocked",
    label: "Report Unsatisfiable Frozen Tests",
    description: blockedClaimToolDescription(),
    parameters: Type.Object({
      conflicts: Type.Array(
        Type.Object({
          path: Type.String({ description: BLOCKED_PATH_DESCRIPTION }),
          reason: Type.String({ description: blockedReasonDescription() }),
        }),
        { minItems: 1, maxItems: 32 },
      ),
    }),
    async execute(_id, raw) {
      const params = raw as BlockedInput;
      const conflicts = Array.isArray(params.conflicts) ? params.conflicts : [];
      return {
        content: [
          {
            type: "text",
            text: `recorded ${conflicts.length} conflicting frozen test file(s)`,
          },
        ],
        details: { conflicts },
      };
    },
  });
}
