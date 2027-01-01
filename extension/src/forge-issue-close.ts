/** The issue-close operation, kept beside the other forge write seams. */
import * as cmds from "./forge-commands.ts";
import type { ForgeType } from "./forge-detect.ts";
import type { WriteRun } from "./forge-writes.ts";

export interface ForgeIssueCloseDeps {
  forge: ForgeType;
  run: WriteRun;
  /** The checked comment writer; a close comment is not a second transport path. */
  comment: (number: number, body: string) => Promise<string>;
}

/** Close an issue, posting an optional comment through the ordinary comment seam first. */
export function forgeIssueClose(deps: ForgeIssueCloseDeps) {
  return {
    issueClose: async (number: number, comment?: string): Promise<void> => {
      if (comment !== undefined) await deps.comment(number, comment);
      await deps.run(cmds.issueCloseCmd(deps.forge, number), () => undefined);
    },
  };
}
