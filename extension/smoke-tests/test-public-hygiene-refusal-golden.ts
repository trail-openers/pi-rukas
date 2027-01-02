#!/usr/bin/env bun
/** Golden rows for every refusal arm in both visibility states. */
import { readFileSync } from "node:fs";
import type { GenericCategory } from "../src/public-denylist.ts";
import { unseenPublishReason } from "../src/public-hygiene-publish-shapes.ts";
import {
  type RefusalContext,
  denylistUnreadableRefusal,
  refusalFor,
  refusalPrefix,
} from "../src/public-hygiene-refusals.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

interface Row {
  id: string;
  arm: "denylist" | "generic" | "unreadable" | "denylist-unreadable" | "unseen" | "self";
  state: "confirmed-public" | "could-not-check";
  surface?: string;
  category?: GenericCategory;
  reason?: string;
  pushVerb?: string;
  expected: string;
}
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/public-hygiene-refusals.json", import.meta.url), "utf8"),
) as { denylistPath: string; rows: Row[] };

await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: fixture.denylistPath }, async () => {
  for (const row of fixture.rows) {
    const unknown = row.state === "could-not-check";
    const context: RefusalContext = {
      visibility: row.state,
      target: unknown
        ? {
            owner: "other",
            repo: "proj",
            host: "gitlab.example",
            source: "flag",
            hostSource: "origin",
          }
        : { owner: "acme", repo: "widget", host: "github.com", source: "origin" },
    };
    let actual: string | undefined;
    if (row.arm === "denylist") {
      actual = refusalFor(
        undefined,
        { location: row.surface ?? "body", line: 4 },
        undefined,
        "",
        context,
      );
    } else if (row.arm === "generic") {
      actual = refusalFor(
        undefined,
        undefined,
        { location: row.surface ?? "body", category: row.category ?? "home-path" },
        "",
        context,
      );
    } else if (row.arm === "unreadable") {
      actual = refusalFor(
        { location: row.surface ?? "body", reason: row.reason ?? "could not be read" },
        undefined,
        undefined,
        row.pushVerb ?? "",
        context,
      );
    } else if (row.arm === "denylist-unreadable") {
      actual = denylistUnreadableRefusal(row.reason ?? "EACCES", context);
    } else if (row.arm === "self") {
      actual = refusalFor(
        { location: row.surface ?? "push", reason: row.reason ?? "", selfRefusal: true },
        undefined,
        undefined,
        row.pushVerb ?? "push",
        context,
      );
    } else {
      actual = unseenPublishReason(refusalPrefix(context));
    }
    assert(actual === row.expected, `golden refusal ${row.id}`);
    if (unknown) {
      assert(!actual.includes("public repository"), `${row.id}: unknown visibility is not public`);
      assert(actual.includes("gitlab.example"), `${row.id}: unknown refusal names the host`);
    }
  }
});

process.exit(exit);
