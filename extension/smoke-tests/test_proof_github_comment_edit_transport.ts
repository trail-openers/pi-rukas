import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createForge } from "../src/forge.ts";
import { readStoredCommentById } from "../src/forge-read-back.ts";
import { ghDetection } from "./forge-fixtures.ts";

let stored = "original";
const replacement = "replacement body";
const forge = createForge(ghDetection("owner", "repo"), {
  visibility: async () => true,
  execFn: async (cmd: string) => {
    if (cmd.includes("/issues/comments/7")) {
      const field = /--field "body=@([^"]+)"/.exec(cmd);
      if (field?.[1] !== undefined) {
        // gh api --field is literal; unlike glab api it does not expand @file.
        stored = `@${field[1]}`;
      } else {
        const input = /--input ([^ ]+)/.exec(cmd);
        if (input?.[1] !== undefined) {
          const payload = JSON.parse(readFileSync(input[1], "utf8")) as { body?: unknown };
          stored = typeof payload.body === "string" ? payload.body : "unreadable";
        } else {
          stored = "unexpected transport";
        }
      }
      return { stdout: JSON.stringify({ body: stored }) };
    }
    if (cmd.includes("--json comments"))
      return { stdout: JSON.stringify({ comments: [{ id: 7, body: stored }] }) };
    throw new Error(`unexpected command: ${cmd}`);
  },
});

await forge.issueCommentEdit?.(42, 7, replacement).catch(() => undefined);
assert.equal(stored, replacement, "GitHub must store the comment text, not an @file pointer");

const readBack = await readStoredCommentById(
  "github",
  async (_cmd, map) =>
    map(
      JSON.stringify({
        comments: [
          {
            id: "IC_kwDO_example",
            body: replacement,
            html_url: "https://github.com/owner/repo/issues/42#issuecomment-61",
          },
        ],
      }),
    ),
  42,
  61,
);
assert.equal(readBack, replacement, "GraphQL comment ids must read back by their numeric REST id");
