#!/usr/bin/env bun
/** The forge issue-close seam: comment transport first, then the close command. */
import { createForge, forgeCommands } from "../src/forge.ts";
import { ghDetection, glDetection, mkExec } from "./forge-fixtures.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

assert(
  forgeCommands.issueCloseCmd("github", 42) === "gh issue close 42" &&
    forgeCommands.issueCloseCmd("gitlab", 42) === "glab issue close 42",
  "both command builders use their forge's issue-close verb",
);

for (const forge of ["github", "gitlab"] as const) {
  const github = forge === "github";
  const comment = "<!-- pi-rukas:land-closed issue=7 -->\nPR #42 merged at merge commit abc.";
  const { fn, calls } = mkExec({
    [github ? "gh issue comment 42" : "glab api --method POST"]: {
      stdout: github
        ? "https://github.com/acme/widget/issues/42#issuecomment-1\n"
        : JSON.stringify({ id: 1, body: comment }),
    },
    [github ? "gh issue view 42 --json comments" : "glab api \"/projects/:id/issues/42/notes?per_page=100\" --output json"]: {
      stdout: github
        ? JSON.stringify({ comments: [{ id: 1, body: comment }] })
        : JSON.stringify([{ id: 1, body: comment }]),
    },
    [github ? "gh issue close 42" : "glab issue close 42"]: { stdout: "" },
  });
  const detection = github ? ghDetection("acme", "widget") : glDetection("acme", "widget");
  const adapter = createForge(detection, { execFn: fn });
  await adapter.issueClose(42, comment);
  const commentAt = calls.findIndex((call) =>
    github ? call.includes("issue comment") : call.includes("--method POST"),
  );
  const closeAt = calls.findIndex((call) => call.includes("issue close"));
  assert(
    commentAt >= 0 && closeAt > commentAt,
    `${forge}: the optional comment is posted before the close`,
  );

  const plain = mkExec({
    [github ? "gh issue close 42" : "glab issue close 42"]: { stdout: "" },
  });
  const plainAdapter = createForge(detection, { execFn: plain.fn });
  await plainAdapter.issueClose(42);
  assert(
    plain.calls.length === 1 && plain.calls[0]?.includes("issue close"),
    `${forge}: a close without a comment issues only the close command`,
  );
}

process.exit(exit);
