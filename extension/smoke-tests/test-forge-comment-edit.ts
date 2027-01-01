#!/usr/bin/env bun
/** Existing overflow comments are replaced through the native comment-edit route. */
import { readFileSync } from "node:fs";
import { createForge } from "../src/forge.ts";
import type { ForgeDetection, ForgeType } from "../src/forge-detect.ts";

let failed = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    failed = 1;
    console.error(`✗ ${message}`);
  }
}

function detection(forge: ForgeType): ForgeDetection {
  return {
    forge,
    source: "known-host",
    host: forge === "github" ? "github.com" : "gitlab.com",
    remote: "origin",
    url: `https://${forge === "github" ? "github.com" : "gitlab.com"}/o/r.git`,
  };
}

function bodyFile(command: string): string {
  const input = /--input ([^ ]+)/.exec(command);
  if (input?.[1] !== undefined) {
    const payload = JSON.parse(readFileSync(input[1], "utf8")) as { body?: unknown };
    if (typeof payload.body === "string") return payload.body;
  }
  const match = /body=@([^"]+)/.exec(command);
  if (match?.[1] === undefined) throw new Error(`no body file in ${command}`);
  return readFileSync(match[1], "utf8");
}

{
  let sent = "";
  let patchCommand = "";
  const forge = createForge(detection("github"), {
    visibility: async () => true,
    execFn: async (cmd: string) => {
      if (cmd.includes("/issues/comments/7")) {
        patchCommand = cmd;
        sent = bodyFile(cmd);
        return { stdout: "{}" };
      }
      if (cmd.includes("--json comments"))
        return { stdout: JSON.stringify({ comments: [{ id: 7, body: sent }] }) };
      throw new Error(`unexpected command: ${cmd}`);
    },
  });
  await forge.issueCommentEdit?.(42, 7, "replacement");
  assert(sent === "replacement", "GitHub sends the comment body through the file transport");
  assert(
    patchCommand.includes("gh api -X PATCH") &&
      patchCommand.includes("/repos/o/r/issues/comments/7"),
    "GitHub patches the existing issue comment",
  );
}

{
  let sent = "";
  let command = "";
  const forge = createForge(detection("gitlab"), {
    visibility: async () => true,
    execFn: async (cmd: string) => {
      command = cmd;
      sent = bodyFile(cmd);
      return { stdout: JSON.stringify({ body: sent }) };
    },
  });
  await forge.issueCommentEdit?.(42, 7, "replacement");
  assert(sent === "replacement", "GitLab sends the note body through the file transport");
  assert(
    command.includes("glab api -X PUT") && command.includes("/issues/42/notes/7"),
    "GitLab updates the existing issue note",
  );
}

process.exit(failed);
