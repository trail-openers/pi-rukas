#!/usr/bin/env bun
/** Golden refusal text for each visibility state and refusal arm. */
import { readFileSync } from "node:fs";
import { WITHHELD, withoutRule } from "../src/lean-public-words.ts";
import { unseenPublishReason } from "../src/public-hygiene-publish-shapes.ts";
import {
  denylistRefusal,
  genericRefusal,
  refusalContext,
  refusalFor,
  unreadableRefusal,
} from "../src/public-hygiene-refusals.ts";
import {
  resetVisibilityCacheForTests,
  visibilityState,
} from "../src/public-hygiene-visibility.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const HOST = "gitlab.example.test";

await withEnv({ PI_ENSEMBLE_PUBLIC_DENYLIST: "/tmp/pi-rukas-golden-denylist" }, async () => {
  const golden = JSON.parse(
    readFileSync(new URL("./fixtures/public-hygiene-refusals.json", import.meta.url), "utf8"),
  ) as Record<string, Record<string, string>>;
  const confirmed = refusalContext("confirmed-public", {
    owner: "acme",
    repo: "widget",
    host: "github.com",
    source: "origin",
    hostSource: "explicit",
  });
  const unknown = refusalContext("could-not-check", {
    owner: "group",
    repo: "project",
    host: HOST,
    source: "flag",
    hostSource: "origin",
  });
  const custom = refusalFor(
    {
      location: "body",
      reason: "Refused: this publish would put private text in a public repository.",
      selfRefusal: true,
    },
    undefined,
    undefined,
    "",
    unknown,
  );
  assert(
    custom !== undefined && !custom.includes("public repository") && custom.includes(HOST),
    "a custom refusal cannot reintroduce the false public claim",
  );
  assert(
    custom !== undefined && withoutRule(custom) === WITHHELD,
    "the lean withheld projection still replaces the whole custom refusal",
  );
  const uncontextual = refusalFor(
    {
      location: "body",
      reason: "Refused: this publish would put private text in a public repository.",
      selfRefusal: true,
    },
    undefined,
    undefined,
  );
  assert(
    uncontextual !== undefined &&
      !uncontextual.includes("public repository") &&
      uncontextual.includes("visibility could not be checked"),
    "even a context-free custom refusal cannot print the false public claim",
  );

  resetVisibilityCacheForTests();
  const timeoutTarget = { owner: "acme", repo: "widget", host: "github.com" };
  const timeoutState = await visibilityState(timeoutTarget, {
    lookup: () => new Promise<boolean>(() => undefined),
    timeoutMs: 5,
  });
  assert(timeoutState === "could-not-check", "a timed-out lookup has unknown visibility");
  const timeoutRefusal = denylistRefusal(
    { location: "body", line: 2 },
    refusalContext(timeoutState, timeoutTarget),
  );
  assert(
    timeoutRefusal.includes("github.com") &&
      timeoutRefusal.includes("visibility could not be checked") &&
      !timeoutRefusal.includes("public repository"),
    "a timed-out lookup names the host and unknown visibility in the refusal",
  );

  for (const [state, context] of [
    ["confirmed-public", confirmed],
    ["could-not-check", unknown],
  ] as const) {
    const actual = {
      denylist: denylistRefusal({ location: "body", line: 2 }, context),
      generic: genericRefusal("body", "private-ipv4", context),
      unreadable: unreadableRefusal("body", "could not be read", "", context),
      unseen: unseenPublishReason(context),
    };
    for (const arm of ["denylist", "generic", "unreadable", "unseen"] as const) {
      assert(actual[arm] === golden[state]?.[arm], `golden refusal: ${state}/${arm}`);
      if (arm !== "unseen") {
        assert(withoutRule(actual[arm]) === WITHHELD, `lean withheld wording: ${state}/${arm}`);
      }
    }
  }
});

process.exit(exit);
