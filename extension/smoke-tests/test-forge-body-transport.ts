#!/usr/bin/env bun
/**
 * #2936 — the forge layer's own rule about a body it is about to publish.
 *
 * In a self-hosted GitLab field run, comments landed whose whole body was the
 * literal text `@` plus a file path: a writer handed a body STRING to a builder
 * whose other arm takes the path of a temp file, and `glab api`'s `-F/--field`
 * expanded `@path` into whatever that path named. The forge answered 201 and
 * printed a URL, so nothing downstream saw it. The writers are fixed; this file
 * pins the rule the LAYER now holds, so a future writer cannot do it again:
 *
 *   AC1 — one row per file-transport writer (issue comment, issue edit, PR/MR
 *         comment on both forges, the GitHub create arms, the legacy file arms of
 *         the glab creates): the whole-trimmed-body `@`-path token is refused
 *         BEFORE any command is built, with a message naming the cause and the
 *         writer. A real body that merely CONTAINS an at-path still posts. The
 *         token shape is pinned both ways — an extension-less temp path (POSIX or
 *         Windows) refuses, a mention does not.
 *   AC2 — after a comment, note or issue write the stored text is compared with
 *         the CHECKED string handed to the body-to-file seam. Its rows live in
 *         `test-forge-body-read-back.ts` (split at the §12 size cap along the rule's
 *         own seam: the refusal BEFORE the command stays here, the confirmation AFTER
 *         it is there); the AC4/mech switch-off rows below are the read-back's
 *         baseline and so stay with the writer rows they judge.
 *   AC3 — the merge guard's round-cap disclosure condition: a path-only body in
 *         the comment list does NOT count as a disclosure (the marker is absent),
 *         and the real marker text does.
 *   AC1b — the refusal is unconditional: it fires with `PI_ENSEMBLE_PUBLIC_HYGIENE=0`.
 *   AC4/mech — the named switch `PI_ENSEMBLE_FORGE_BODY_TRANSPORT=0` restores the
 *         unrefused path for at least one writer, which is how the rows above are
 *         OBSERVED red rather than merely asserted.
 *
 * Runtime: mocked exec (no network).
 */

import { createForge } from "../src/forge.ts";
import { ghDetection, glDetection } from "./forge-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";
import { MENTION, POINTER, PROSE, refusalOf, rig } from "./lib/forge-body-transport-rig.ts";

let exit = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const editPr = (forge: ReturnType<typeof createForge>, body: string): Promise<void> => {
  if (forge.prEdit === undefined) throw new Error("prEdit is missing");
  return forge.prEdit(17, body);
};

/** Every writer reachable through the adapter, with the call that reaches it. */
const WRITERS: Array<{
  name: string;
  detection: () => ReturnType<typeof ghDetection>;
  /** The adapter call under test, with the body the row drives. */
  invoke: (forge: ReturnType<typeof createForge>, body: string) => Promise<unknown>;
}> = [
  {
    name: "issue comment (github)",
    detection: () => ghDetection("acme", "widget"),
    invoke: (f, b) => f.issueComment(7, b),
  },
  {
    name: "issue comment (gitlab)",
    detection: () => glDetection("acme", "widget"),
    invoke: (f, b) => f.issueComment(7, b),
  },
  {
    name: "issue edit (github)",
    detection: () => ghDetection("acme", "widget"),
    invoke: (f, b) => f.issueEdit(7, b),
  },
  {
    name: "issue edit (gitlab)",
    detection: () => glDetection("acme", "widget"),
    invoke: (f, b) => f.issueEdit(7, b),
  },
  {
    name: "pull request edit (github)",
    detection: () => ghDetection("acme", "widget"),
    invoke: editPr,
  },
  {
    name: "pull request edit (gitlab)",
    detection: () => glDetection("acme", "widget"),
    invoke: editPr,
  },
  {
    name: "pull request comment (github)",
    detection: () => ghDetection("acme", "widget"),
    invoke: (f, b) => f.prComment(17, b),
  },
  {
    name: "merge request comment (gitlab)",
    detection: () => glDetection("acme", "widget"),
    invoke: (f, b) => f.prComment(17, b),
  },
  {
    name: "issue create (github, body file)",
    detection: () => ghDetection("acme", "widget"),
    invoke: (f, b) => f.issueCreate("T", b),
  },
  {
    name: "pull request create (github, body file)",
    detection: () => ghDetection("acme", "widget"),
    invoke: (f, b) => f.prCreate("T", "feature/x", b, {}),
  },
  {
    name: "pull request create (gitlab, argv arm)",
    detection: () => glDetection("acme", "widget"),
    invoke: (f, b) => f.prCreate("T", "feature/x", b, {}),
  },
  // The legacy file arms of the glab creates share the seam and get the refusal
  // (no read-back: they are pending deletion).
  {
    name: "issue create (gitlab, legacy file arm)",
    detection: () => glDetection("acme", "widget"),
    invoke: (f, b) => f.issueCreate("T", b),
  },
  {
    name: "pull request create (gitlab, legacy file arm)",
    detection: () => glDetection("acme", "widget"),
    invoke: (f, b) => f.prCreate("T", "feature/x", b, {}),
  },
];

// ── AC1: one row per writer — refused before any command is built ──────────

for (const w of WRITERS) {
  const legacy = w.name.includes("legacy");
  // The GitHub writes are held to the publish check first, and that check reads
  // the target's visibility — a read, not a post, and the one command a GitHub
  // refusal is allowed to have caused. A GitLab write asks nothing: its adapter
  // knows its own slug.
  const postCount = (calls: string[]): number =>
    calls.filter(
      (c) =>
        // The publish check's visibility read (`gh api repos/o/r --jq .private`) and
        // any view/notes READ are reads, not writes; only a command that could put
        // bytes on the forge counts here.
        !/api repos\/[^ ]* --jq|\/notes| issue view | pr view |\/-\/issues\/|\/-\/merge_requests\//.test(
          c,
        ),
    ).length;
  const run = async () => {
    const { fn, calls } = rig({ write: () => "", read: () => "" });
    const forge = createForge(w.detection(), { execFn: fn });
    const refused = legacy
      ? await withEnv(legacySwitch(w.name), async () => refusalOf(() => w.invoke(forge, POINTER)))
      : await refusalOf(() => w.invoke(forge, POINTER));
    return { refused, posts: postCount(calls) };
  };
  const { refused, posts } = await run();
  assert(
    refused !== undefined && /path reference/.test(refused) && /forge /.test(refused),
    `${w.name}: a body that is only an @-path is refused, and the message names the writer (${String(refused).slice(0, 70)})`,
  );
  assert(
    refused !== undefined && /@/.test(refused),
    `${w.name}: …and names the cause (the @ transport), not a generic error`,
  );
  assert(
    posts === 0,
    `${w.name}: and refusal happens BEFORE any write command is built (${posts} posts)`,
  );
}

/** The switch that puts one create's legacy file arm back. */
function legacySwitch(name: string): Record<string, string> {
  return name.startsWith("issue")
    ? { PI_ENSEMBLE_GLAB_ISSUE_CREATE: "0" }
    : { PI_ENSEMBLE_GLAB_MR_CREATE: "0" };
}

// ── AC1 (token shape): the pointer shape pinned both ways ───────────────────

{
  const { fn } = rig({ write: () => "", read: () => "" });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const shapes: Array<[string, boolean]> = [
    // The forge's own extension-less temp path — the real defect shape.
    [POINTER, true],
    ["@/tmp/forge-edit-1/body.md", true],
    ["  @./relative/path.md  ", true],
    ["@a/b", true],
    ["@a/b (no extension, absolute-ish)", false],
    // A body that merely contains such a token is prose and posts.
    [PROSE, false],
    // A mention is not a path: no separator.
    [MENTION, false],
    ["@all", false],
    // Whitespace inside the token is prose, not one token.
    ["@/tmp/a b", false],
    // A token with no at-sign is nothing.
    ["/tmp/a/b.md", false],
    // A Windows pointer is the same lost body as a POSIX one: `\` is the Windows
    // separator, and a mention never contains one.
    ["@C:\\Users\\x\\body.md", true],
    ["@\\\\host\\share\\body.md", true],
  ];
  for (const [body, mustRefuse] of shapes) {
    const refused = (await refusalOf(() => forge.issueComment(7, body))) !== undefined;
    assert(
      refused === mustRefuse,
      `shape ${JSON.stringify(body.slice(0, 30))}: ${mustRefuse ? "refused" : "accepted"}${refused === mustRefuse ? "" : " — WRONG"}`,
    );
  }
}

// ── AC1: a real body that merely contains an at-path still posts ────────────

{
  const { fn, calls } = rig({
    write: () => "https://gitlab.com/acme/widget/-/issues/7#note_1",
    read: () => JSON.stringify([{ id: 1, body: PROSE, author: { username: "bot" } }]),
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, PROSE));
  assert(
    err === undefined,
    `a body containing an at-path is NOT refused (${String(err).slice(0, 70)})`,
  );
  assert(
    calls.some((c) => c.includes("/notes")),
    "…and it was posted",
  );
}

// ── AC1b: the refusal is unconditional — the hygiene off-switch does not lift it ──

{
  await withEnv({ PI_ENSEMBLE_PUBLIC_HYGIENE: "0" }, async () => {
    const { fn, calls } = rig({ write: () => "", read: () => "" });
    const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
    const refused = await refusalOf(() => forge.issueComment(7, POINTER));
    assert(
      refused !== undefined && /path reference/.test(refused),
      `the refusal fires with PI_ENSEMBLE_PUBLIC_HYGIENE=0 (${String(refused).slice(0, 60)})`,
    );
    assert(calls.length === 0, "…and still nothing was exec'd");
  });
}

// ── AC3: the merge guard does NOT count a path-only body as a disclosure ────

{
  const { evaluateRoundCapMerge, lensResidualsMarker } = await import(
    "../src/merge-guard-round-cap.ts"
  );
  const good = {
    branch: "feature/x",
    // `as const` on the two unions: this block moved out of the file whose type
    // context narrowed it, and `LedgerEntry` narrows both to unions, not `string`.
    kind: "lens" as const,
    patchId: "p1",
    passed: false,
    at: 2,
    detail: "ISSUES_FOUND",
    hasCritical: false,
    blockingCounts: { CRITICAL: 0, HIGH: 1, MEDIUM: 0 },
    blockingBar: "MEDIUM" as const,
    headSha: "a".repeat(40),
    round: 3,
  };
  const sha = "a".repeat(40);
  // Negative row: the comment list carries the pointer the field run stored. It
  // is handed to the evaluation DIRECTLY (the same list the guard's reader fills
  // from the forge) — nothing is posted, so the row cannot be red for a refusal.
  const negative = evaluateRoundCapMerge([good], "feature/x", "p1", [POINTER], sha);
  assert(
    negative.applies === true && negative.allowed === false,
    "a path-only comment body is NOT a disclosure (the round-capped merge stays refused)",
  );
  assert(
    !POINTER.includes(lensResidualsMarker("feature/x", "p1")),
    "…for the right reason: the marker is absent from the stored text, not because a writer refused",
  );
  assert(
    /disclosure|marker|comment/i.test(negative.failedCondition ?? ""),
    `…and the refusal names the disclosure condition (${String(negative.failedCondition).slice(0, 60)})`,
  );
  // Positive row: the real marker text satisfies it.
  const marker = lensResidualsMarker("feature/x", "p1");
  const positive = evaluateRoundCapMerge(
    [good],
    "feature/x",
    "p1",
    [`residual findings\n${marker}`],
    sha,
  );
  assert(
    positive.applies === true && positive.allowed === true,
    "a comment carrying the real marker IS a disclosure (the row is not vacuously red)",
  );
  // And no writer refusal was involved in either: the marker text never reaches
  // a writer here, and a refusal's message shape is absent from both verdicts.
  assert(
    !/path reference|glab api/.test(String(negative.failedCondition)) &&
      !/path reference|glab api/.test(String(positive.failedCondition)),
    "neither verdict came from a writer refusal",
  );
}

// ── AC4/mechanism: the named switch restores the unrefused path ─────────────

{
  // With the switch off, the SAME writer on the SAME body must post instead of
  // refusing — the row that makes the refusal rows observable as red rather than
  // decoration. This is the mutant: `forge-body-transport-switch.ts` returns the
  // pre-#2936 write path byte for byte.
  await withEnv({ PI_ENSEMBLE_FORGE_BODY_TRANSPORT: "0" }, async () => {
    const { fn, calls } = rig({
      write: () => JSON.stringify({ id: 1, body: POINTER, created_at: "2026-01-01T00:00:00Z" }),
      read: () => JSON.stringify([{ id: 1, body: POINTER, author: { username: "bot" } }]),
    });
    const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
    const err = await refusalOf(() => forge.issueComment(7, POINTER));
    assert(
      err === undefined,
      `with the switch off, the path-token body is NOT refused (${String(err).slice(0, 60)})`,
    );
    assert(
      calls.some((c) => c.includes("/notes")),
      "…and it reaches the forge — the unguarded baseline the rows above are observed red on",
    );
    // The read-back goes off with it: a stored pointer is no longer a verdict.
    // Pinned on the command this seam's OWN read-back issues — the MR notes
    // endpoint (`prCommentsCmd`) or the issue notes list with its page parameter
    // (`issueCommentsCmd`) — not on a shape that no read of either seam can ever
    // produce, which would assert nothing at all.
    const off = rig({
      write: () => "https://gitlab.com/acme/widget/-/issues/7#note_1",
      read: () => JSON.stringify([{ id: 1, body: POINTER, author: { username: "bot" } }]),
    });
    const offForge = createForge(glDetection("acme", "widget"), { execFn: off.fn });
    const offErr = await refusalOf(() => offForge.issueComment(7, POINTER));
    assert(
      offErr === undefined,
      `…a stored pointer is no verdict with the switch off (${String(offErr).slice(0, 60)})`,
    );
    // The rig above answers the write with a note row that CARRIES the stored text, so
    // a read-back still in force short-circuits on that reply and never issues a thread
    // read — the row would pass on the reply alone. This second rig answers the write
    // with the URL line a real post prints (no stored text), so any read-back still
    // wired must issue its own command to have a verdict at all. The pattern names the
    // command this seam's own read-back builds (`issueCommentsCmd`), not a shape no
    // read of either seam can produce, which would assert nothing at all.
    assert(
      !off.calls.some((c) => /notes\?per_page=100/.test(c)),
      `…and no read-back command is issued with the guarantees off (${off.calls
        .filter((c) => /per_page=100/.test(c))
        .join(" | ")})`,
    );
  });
}

process.exit(exit);
