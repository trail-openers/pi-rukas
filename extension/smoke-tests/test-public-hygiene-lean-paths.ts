#!/usr/bin/env bun
/** The lean publish and comment seams share the unknown-visibility refusal context. */
import { spawnSync } from "node:child_process";
import { resetDenylistCacheForTests } from "../src/public-denylist.ts";
import { PublicHygieneError } from "../src/public-hygiene-config.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import { checkedForPublish } from "../src/lean-derive-publish.ts";
import { deliverComment } from "../src/lean/io.ts";
import { fakeForge, container } from "./lib/lean-fake-forge.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const TERM = "lean-private-host";
const HOST = "gitlab.lean.example.test";
const forge = fakeForge("gitlab", "body", TERM);
const at = container(forge);
const remote = spawnSync(
  "git",
  ["-C", at.dir, "remote", "set-url", "origin", `https://${HOST}/group/project.git`],
  { env: gitTestEnv() },
);
assert(remote.status === 0, "the fixture remote names the self-hosted forge");

try {
  await withEnv(
    { ...forge.env, PI_ENSEMBLE_FORGE: "gitlab", PI_ENSEMBLE_DEBUG: "1" },
    async () => {
      resetDenylistCacheForTests();
      resetVisibilityCacheForTests();
      const written: string[] = [];
      const realWrite = process.stderr.write.bind(process.stderr);
      process.stderr.write = ((chunk: string | Uint8Array) => {
        written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        return true;
      }) as typeof process.stderr.write;
      let checked: Awaited<ReturnType<typeof checkedForPublish>>;
      try {
        checked = await checkedForPublish(at.dir, `deploy ${TERM}`);
      } finally {
        process.stderr.write = realWrite;
      }
      assert(checked === undefined, "the lean publish path withholds dirty text");
      const traceText = written.join("");
      assert(
        traceText.includes(HOST) &&
          traceText.includes("group/project") &&
          traceText.includes("denylist line 1") &&
          traceText.includes("surface issue comment") &&
          traceText.includes("visibility=could-not-check"),
        "the lean publish trace carries the shared target, category and surface",
      );
      assert(!traceText.includes(TERM), "the lean diagnostic never prints the term");

      let refused: unknown;
      try {
        await deliverComment(at.dir, 7, `deploy ${TERM}`, "test");
      } catch (err) {
        refused = err;
      }
      assert(refused instanceof PublicHygieneError, "the lean comment path refuses before posting");
      const message = (refused as Error).message;
      assert(
        message.includes(HOST) &&
          message.includes("visibility could not be checked") &&
          message.includes("issue comment") &&
          !message.includes("public repository") &&
          !message.includes(TERM),
        "the lean comment refusal names the target and surface without a false public claim",
      );
      assert(
        (refused as PublicHygieneError).diagnostic?.includes("visibility=could-not-check") === true,
        "the lean comment error carries the same diagnostic as the publish path",
      );

      await deliverComment(at.dir, 7, "a clean comment", "test");
      assert(
        forge.read().comments.includes("a clean comment"),
        "a clean lean comment still reaches the adapter",
      );
    },
  );
} finally {
  at.cleanup();
  forge.cleanup();
}

process.exit(exit);
