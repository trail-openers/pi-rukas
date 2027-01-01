#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mergeEvidenceViewCmd, prChecksCmd } from "../src/forge-commands.ts";
import { gatherMergeEvidence } from "../src/work-driver-merge-evidence.ts";

const number = 17;
const oldView = "gh pr view 17 --json mergeStateStatus,mergeable,state,headRefOid,author,baseRefName,isCrossRepository";
const checks = prChecksCmd("github", number);
const head = "a".repeat(40);
const exec = async (cmd: string) => {
  if (cmd === oldView || cmd === mergeEvidenceViewCmd(number)) {
    if (cmd.includes("baseRefOid")) {
      throw Object.assign(new Error('Unknown JSON field: "baseRefOid"'), {
        code: 1,
        stderr: 'Unknown JSON field: "baseRefOid"',
      });
    }
    return {
      stdout: JSON.stringify({
        mergeStateStatus: "CLEAN",
        mergeable: "MERGEABLE",
        state: "OPEN",
        headRefOid: head,
        author: { login: "dev" },
        baseRefName: "main",
        isCrossRepository: false,
      }),
    };
  }
  if (cmd === checks)
    return { stdout: JSON.stringify([{ name: "ci", state: "SUCCESS", bucket: "pass" }]) };
  throw new Error(`unexpected command: ${cmd}`);
};

const result = await gatherMergeEvidence(exec, "/repo", number, "github");
assert.equal(
  result.ok,
  true,
  `gh 2.60 supported the old evidence read; baseRefOid must not break it: ${JSON.stringify(result)}`,
);
