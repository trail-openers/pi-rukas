#!/usr/bin/env bun
/** Pin the shared refusal renderer independently of its callers. */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  denylistUnreadableRefusal,
  denylistRefusal,
  genericRefusal,
  refusalFor,
  unreadableRefusal,
} from "../src/public-hygiene-refusals.ts";
import { unseenPublishReason } from "../src/public-hygiene-publish-shapes.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const denylistPath = "/tmp/pi-rukas-public-hygiene-refusal-golden-denylist";
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/public-hygiene-refusals.json", import.meta.url), "utf8"),
) as { rows: Record<string, string> };
const troubleshooting = readFileSync(
  new URL("../../docs/troubleshooting.md", import.meta.url),
  "utf8",
);
assert(
  troubleshooting.includes("visibility could not be checked") &&
    troubleshooting.includes("never calls the\nrepository public"),
  "the troubleshooting guide documents the could-not-check wording",
);
const unknown = {
  visibility: "could-not-check",
  target: {
    owner: "group",
    repo: "project",
    host: "gitlab.example.test",
    resolvedFrom: "repository-flag",
    hostSource: "clone-origin",
  },
} as const;
const confirmed = {
  visibility: "confirmed-public",
  target: { owner: "acme", repo: "widget", host: "github.com" },
} as const;

writeFileSync(denylistPath, "# synthetic\nsynthetic-private-term\n", "utf8");
try {
  await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: denylistPath }, async () => {
    const actual: Record<string, string> = {
      "denylist-unknown": denylistRefusal({ location: "pull request text", line: 2 }, unknown),
      "generic-unknown": genericRefusal("merge request text", "private-ipv4", unknown),
      "unreadable-unknown": unreadableRefusal("issue text", "could not be read", "", unknown),
      "denylist-unreadable-unknown": denylistUnreadableRefusal("EACCES", unknown, "issue text"),
      "unseen-unknown": unseenPublishReason(unknown),
      "denylist-public": denylistRefusal({ location: "body", line: 2 }, confirmed),
      "generic-public": genericRefusal("comment", "home-path", confirmed),
      "unreadable-public": unreadableRefusal("body", "could not be read", "", confirmed),
      "unseen-public": unseenPublishReason(confirmed),
      // The push scanner is github.com-only; this row pins that surface without
      // inventing an unreachable non-GitHub push refusal.
      "push-public":
        refusalFor(
          { location: "push", reason: "could not be read" },
          undefined,
          undefined,
          "push",
          confirmed,
        ) ?? "",
    };
    for (const [name, expected] of Object.entries(fixture.rows)) {
      assert(actual[name] === expected, `${name}: rendered refusal matches the golden fixture`);
      if (name.endsWith("unknown")) {
        assert(!actual[name]?.includes("public repository"), `${name}: no false public claim`);
        assert(!actual[name]?.includes("synthetic-private-term"), `${name}: no matched term`);
      }
    }
  });
} finally {
  rmSync(denylistPath, { force: true });
}
process.exit(exit);
