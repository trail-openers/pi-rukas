#!/usr/bin/env bun
/** The lean publish and comment channels keep WITHHELD, while debug names the target. */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { deliverComment } from "../src/lean/io.ts";
import { replyPublishProblem } from "../src/lean-derive-publish.ts";
import { WITHHELD } from "../src/lean-public-words.ts";
import { PublicHygieneError } from "../src/public-hygiene-config.ts";
import { tempGitRepo } from "./lib/lean-spec-intake-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const HOST = "gitlab.example.test";
const TERM = "synthetic-private-term";
const { dir, cleanup } = tempGitRepo("refusal-wording");
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, `# synthetic\n${TERM}\n`, "utf8");
const remote = spawnSync("git", ["-C", dir, "remote", "add", "origin", `git@${HOST}:group/project.git`], {
  encoding: "utf8",
});
assert(remote.status === 0, "the lean fixture has a self-hosted GitLab origin");

try {
  await withEnv(
    {
      PI_ENSEMBLE_PUBLIC_DENYLIST: denylist,
      PI_ENSEMBLE_FORGE: "gitlab",
      PI_ENSEMBLE_DEBUG: "1",
    },
    async () => {
      const written: string[] = [];
      const realWrite = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string | Uint8Array) => {
        written.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
        return true;
      }) as typeof process.stderr.write;
      let commentError: unknown;
      try {
        const reply = await replyPublishProblem(dir, `deployed on ${TERM}`);
        assert(reply === WITHHELD, "the lean reply keeps its single WITHHELD sentence");
        await deliverComment(dir, 1, `deployed on ${TERM}`, "report").catch((err: unknown) => {
          commentError = err;
        });
      } finally {
        process.stderr.write = realWrite;
      }
      const trace = written.join("");
      assert(
        commentError instanceof PublicHygieneError,
        "the lean comment is refused before the forge write",
      );
      const message = commentError instanceof Error ? commentError.message : "";
      for (const text of [trace, message]) {
        assert(text.includes(HOST), "the lean refusal names the self-hosted forge host");
        assert(text.includes("visibility could not be checked"), "the lean refusal names unknown visibility");
        assert(text.includes("private denylist"), "the lean refusal names the match category");
        assert(text.includes("issue comment"), "the lean refusal names the comment surface");
        assert(!text.includes(TERM), "the lean refusal does not repeat the term");
        assert(!text.includes("public repository"), "the lean refusal never calls the target public");
      }
    },
  );
} finally {
  cleanup();
}
process.exit(exit);
