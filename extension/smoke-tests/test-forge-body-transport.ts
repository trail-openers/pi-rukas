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
 *         token shape is pinned both ways — an extension-less temp path refuses,
 *         a mention does not.
 *   AC2 — after a comment, note or issue write the stored text is compared with
 *         the CHECKED string handed to the body-to-file seam (trailing newline
 *         normalised). A stored path token, or any other difference, is a failed
 *         write naming both lengths; a read the forge would not answer is a NAMED
 *         SKIP (two reasons) that is never a passed row and never a failed write.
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
import type { ForgeExecFn } from "../src/forge-types.ts";
import { ghDetection, glDetection } from "./forge-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";

let exit = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** The pointer the field run stored: the forge's own extension-less temp path. */
const POINTER = "@/tmp/forge-comment-Ab12Cd/body.md";
/** A body that merely mentions such a path — prose, and it must post. */
const PROSE = "see @src/foo.ts and the note about @/tmp/x/y.md for context";
/** A mention-shaped token: no separator, so not a path. */
const MENTION = "@reviewer";

/** Records the commands the adapter issued, and answers per rule. */
function rig(rules: {
  /** What a write's own reply answers. */
  write: (cmd: string, argv?: string[]) => string;
  /** What a read-back answers, or throws to model an unreadable forge. */
  read: (cmd: string, argv?: string[]) => string;
}): { fn: ForgeExecFn; calls: string[] } {
  const calls: string[] = [];
  const fn: ForgeExecFn = async (cmd, o) => {
    const argv = o?.argv as string[] | undefined;
    const key = argv ? [cmd, ...argv].join(" ") : cmd;
    calls.push(key);
    const words = argv ?? cmd.split(/\s+/);
    const isRead =
      !words.includes("create") &&
      !words.includes("edit") &&
      !words.includes("comment") &&
      !words.includes("--method") &&
      !words.includes("-X") &&
      (words.includes("view") || words.some((w) => /\/notes/.test(w)));
    return { stdout: isRead ? rules.read(cmd, argv) : rules.write(cmd, argv) };
  };
  return { fn, calls };
}

/** Ran the write and got its refusal, or undefined when it posted. */
async function refusalOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}

/** Every writer reachable through the adapter, with the call that reaches it. */
const WRITERS: Array<{
  name: string;
  detection: () => ReturnType<typeof ghDetection>;
  /** The adapter call under test, with the body the row drives. */
  invoke: (forge: ReturnType<typeof createForge>, body: string) => Promise<unknown>;
}> = [
  { name: "issue comment (github)", detection: () => ghDetection("acme", "widget"), invoke: (f, b) => f.issueComment(7, b) },
  { name: "issue comment (gitlab)", detection: () => glDetection("acme", "widget"), invoke: (f, b) => f.issueComment(7, b) },
  { name: "issue edit (github)", detection: () => ghDetection("acme", "widget"), invoke: (f, b) => f.issueEdit(7, b) },
  { name: "issue edit (gitlab)", detection: () => glDetection("acme", "widget"), invoke: (f, b) => f.issueEdit(7, b) },
  { name: "pull request comment (github)", detection: () => ghDetection("acme", "widget"), invoke: (f, b) => f.prComment(17, b) },
  { name: "merge request comment (gitlab)", detection: () => glDetection("acme", "widget"), invoke: (f, b) => f.prComment(17, b) },
  { name: "issue create (github, body file)", detection: () => ghDetection("acme", "widget"), invoke: (f, b) => f.issueCreate("T", b) },
  { name: "pull request create (github, body file)", detection: () => ghDetection("acme", "widget"), invoke: (f, b) => f.prCreate("T", "feature/x", b, {}) },
  { name: "pull request create (gitlab, argv arm)", detection: () => glDetection("acme", "widget"), invoke: (f, b) => f.prCreate("T", "feature/x", b, {}) },
  // The legacy file arms of the glab creates share the seam and get the refusal
  // (no read-back: they are pending deletion).
  { name: "issue create (gitlab, legacy file arm)", detection: () => glDetection("acme", "widget"), invoke: (f, b) => f.issueCreate("T", b) },
  { name: "pull request create (gitlab, legacy file arm)", detection: () => glDetection("acme", "widget"), invoke: (f, b) => f.prCreate("T", "feature/x", b, {}) },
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
        !/api repos\/[^ ]* --jq|\/notes| issue view | pr view |\/-\/issues\/|\/-\/merge_requests\//.test(c),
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
  assert(posts === 0, `${w.name}: and refusal happens BEFORE any write command is built (${posts} posts)`);
}

/** The switch that puts one create's legacy file arm back. */
function legacySwitch(name: string): Record<string, string> {
  return name.startsWith("issue") ? { PI_ENSEMBLE_GLAB_ISSUE_CREATE: "0" } : { PI_ENSEMBLE_GLAB_MR_CREATE: "0" };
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
  assert(err === undefined, `a body containing an at-path is NOT refused (${String(err).slice(0, 70)})`);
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

// ── AC2: a stored path token is a FAILED write, never a success ─────────────

{
  // The GitLab notes write answers 201 with a row whose body IS the pointer —
  // exactly what the field run's forge returned.
  const { fn, calls } = rig({
    write: () => JSON.stringify({ id: 1, body: POINTER, created_at: "2026-01-01T00:00:00Z" }),
    read: () => JSON.stringify([{ id: 1, body: POINTER, author: { username: "bot" } }]),
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, "the prose that was meant to land"));
  assert(
    err !== undefined && /write failed/.test(err) && /path reference/.test(err),
    `a stored @-path is reported as a failed write (${String(err).slice(0, 70)})`,
  );
  assert(
    err !== undefined && /characters/.test(err) && /\d+/.test(err),
    "…naming both lengths (sent and stored)",
  );
  assert(calls.length > 0, "…and the post did reach the forge (the failure is the read-back's verdict)");
}

// ── AC2: any other stored difference is a failed write with both lengths ────

{
  const { fn } = rig({
    write: () => JSON.stringify({ id: 1, body: "tru", created_at: "2026-01-01T00:00:00Z" }),
    read: () => JSON.stringify([{ id: 1, body: "tru", author: { username: "bot" } }]),
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, "a longer body than three characters"));
  assert(
    err !== undefined && /write failed/.test(err) && /sent \d+ characters, stored 3/.test(err),
    `a rewritten stored text is a failed write carrying both lengths (${String(err).slice(0, 90)})`,
  );
}

// ── AC2: the baseline is the CHECKED text, with the trailing newline absorbed ──

{
  // The forge stores the body plus the CLI's own trailing newline. A comparison
  // that did not normalise it would fail EVERY write, so this row is the one a
  // removed normalisation reddens. Each CLI adds its own line ending and the two
  // differ — one newline or two, LF or CRLF — so a comparison that stripped exactly
  // ONE newline reported a body ending in two as a failed write, and a false failure
  // costs a public post: the retry publishes what already landed.
  const body = "the body as sent";
  // One trailing newline is the CLIs, not the author's: the bytes handed the
  // transport carry none and the stored text carries one. A comparison that
  // stripped nothing reddens the FIRST row below, and one that stripped leading
  // whitespace, interior newlines or trailing spaces reddens the last two — so the
  // normalisation is pinned in both directions rather than only in the permissive one.
  for (const [storedSuffix, mustPost, label] of [
    ["\n", true, "one trailing newline is the CLI's, not a disagreement"],
    ["\n\n", true, "a run of trailing newlines is the CLI's, not a disagreement"],
    ["\r\n\n", true, "CRLF and a run of trailing newlines are the CLI's, not a disagreement"],
    [" \n", false, "a trailing SPACE is content and IS a disagreement"],
    ["\n \n", false, "an interior space line is content and IS a disagreement"],
  ] as Array<[string, boolean, string]>) {
    const { fn } = rig({
      write: () =>
        JSON.stringify({
          id: 1,
          body: `${body}${storedSuffix}`,
          created_at: "2026-01-01T00:00:00Z",
        }),
      read: () =>
        JSON.stringify([{ id: 1, body: `${body}${storedSuffix}`, author: { username: "bot" } }]),
    });
    const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
    const err = await refusalOf(() => forge.issueComment(7, body));
    assert(
      mustPost ? err === undefined : err !== undefined && /write failed/.test(err),
      `${label} (${String(err).slice(0, 70)})`,
    );
  }
}

// ── AC2: a read the forge will not answer is a NAMED SKIP, never a pass/failed write ──

{
  for (const reason of ["HTTP 502: comments unreadable", "the notes list answered nothing"]) {
    const { fn, calls } = rig({
      write: () => JSON.stringify({ id: 1, body: "the prose", created_at: "2026-01-01T00:00:00Z" }),
      read: () => {
        throw new Error(reason);
      },
    });
    const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
    let threw: string | undefined;
    try {
      await forge.issueComment(7, "the prose");
    } catch (e) {
      threw = (e as Error).message;
    }
    assert(
      threw === undefined,
      `a read that faults (${reason.slice(0, 24)}) is NOT a failed write (${String(threw).slice(0, 60)})`,
    );
    assert(calls.length > 0, "…and the post itself still went out");
  }
}

{
  // A forge that answers the read with NO text at all is the second named skip
  // reason (`no forge adapter` / an unanswered read) — and an empty answer must
  // never be read as "the forge stored an empty body", which would be a false
  // failed write.
  const { fn } = rig({
    write: () => JSON.stringify({ id: 1, body: "the prose", created_at: "2026-01-01T00:00:00Z" }),
    read: () => "",
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  let threw: string | undefined;
  try {
    await forge.issueComment(7, "the prose");
  } catch (e) {
    threw = (e as Error).message;
  }
  assert(
    threw === undefined,
    `a read that answers nothing is a skip, not a failed write (${String(threw).slice(0, 60)})`,
  );
}

// ── AC2: PR create may be a named skip — the write still reports its row ─────

{
  const { fn } = rig({
    write: () => "https://github.com/acme/widget/pull/17\n",
    read: () => {
      throw new Error("no read seam for a created PR");
    },
  });
  const forge = createForge(ghDetection("acme", "widget"), { execFn: fn });
  const pr = await forge.prCreate("T", "feature/x", "the body", {}).catch(() => undefined);
  assert(pr !== undefined && pr.number === 17, "a PR create whose read-back cannot run still reports its row");
}

// ── AC3: the merge guard does NOT count a path-only body as a disclosure ────

{
  const { evaluateRoundCapMerge, lensResidualsMarker } = await import(
    "../src/merge-guard-round-cap.ts"
  );
  const good = {
    branch: "feature/x",
    kind: "lens",
    patchId: "p1",
    passed: false,
    at: 2,
    detail: "ISSUES_FOUND",
    hasCritical: false,
    blockingCounts: { CRITICAL: 0, HIGH: 1, MEDIUM: 0 },
    blockingBar: "MEDIUM",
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
  const positive = evaluateRoundCapMerge([good], "feature/x", "p1", [`residual findings\n${marker}`], sha);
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
    assert(err === undefined, `with the switch off, the path-token body is NOT refused (${String(err).slice(0, 60)})`);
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
