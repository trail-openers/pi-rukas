#!/usr/bin/env bun
/**
 * #2936 — the read-back's half of the forge body-transport rule: what the layer
 * does with the text the forge answered after a write landed.
 *
 * Split from `test-forge-body-transport.ts` at the §12 size cap, along the seam the
 * rule itself draws: the refusal BEFORE a command is built stays there, the
 * confirmation AFTER the write lives here. The two share `lib/forge-body-transport-rig.ts`,
 * which is the one copy of the read/write split the verdict depends on.
 *
 *   - a stored path token, or any other difference from what was sent, is a FAILED
 *     write naming both lengths;
 *   - a body the CLI ended with a run of newlines, or with CRLF, is NOT a difference —
 *     a false failure costs a public post, because the retry publishes twice;
 *   - a thread page whose NEWEST row is a stranger's still confirms our post: the
 *     post's own row decides the verdict, not a foreign row posted at the same moment;
 *   - a created issue that answers no description is a NAMED SKIP (reported as filed),
 *     never a create error whose retry files a duplicate;
 *   - a read the forge would not answer is a NAMED SKIP, never a pass and never a
 *     failed write.
 *
 * Runtime: mocked exec (no network).
 */

import { readBackStoredText } from "../src/forge-body-transport.ts";
import { createForge } from "../src/forge.ts";
import { overflowComment } from "../src/forge-overflow.ts";
import { ghDetection, glDetection } from "./forge-fixtures.ts";
import { POINTER, refusalOf, rig } from "./lib/forge-body-transport-rig.ts";

let exit = 0;
function assert(cond: unknown, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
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
  assert(
    calls.length > 0,
    "…and the post did reach the forge (the failure is the read-back's verdict)",
  );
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

// ── AC2: the baseline is the CHECKED text, with the CLI's line endings absorbed ──

{
  // Each CLI adds its own line ending to a body it stores and the two differ — one
  // newline or two, LF or CRLF — so a comparison that stripped exactly ONE newline
  // reported a body ending in two as a failed write, and a false failure costs a
  // public post: the retry publishes what already landed. What the normalisation may
  // NOT remove is pinned in the same list: a trailing space, or an interior blank
  // line, is content, and everything the transport might have lost stays visible.
  const body = "the body as sent";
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

// ── AC2/AC4: GitHub drops ASCII control characters from a stored body ─────

{
  // The overflow writer uses --body-file on GitHub. Model the forge's storage
  // normalisation explicitly: BEL, VT, FF, NUL and a lone CR are absent from
  // the row returned by `gh issue view --json comments`.
  const sent = overflowComment(
    "alpha\u0007bravo\u000bcharlie\u000cdelta\u0000echo\rfoxtrot",
  );
  const stored = sent
    .replaceAll("\u0007", "")
    .replaceAll("\u000b", "")
    .replaceAll("\u000c", "")
    .replaceAll("\u0000", "")
    .replaceAll("\r", "");
  const { fn, calls } = rig({
    write: () => "https://github.com/acme/widget/issues/7#issuecomment-1",
    read: () => JSON.stringify({ comments: [{ id: 1, body: stored }] }),
  });
  const forge = createForge(ghDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, sent));
  assert(
    err === undefined,
    `a comment differing only by the forge's control-character normalisation is verified (${String(err).slice(0, 100)})`,
  );
  assert(
    calls.includes("gh issue view 7 --json comments"),
    "the regression exercises the GitHub thread read used after gh prints only a URL",
  );
}

{
  // Tolerating that normalisation must not turn an actual rewrite into a pass.
  const sent = overflowComment("alpha\u0007bravo\u000bcharlie");
  const stored = overflowComment("alpha\u0007bravo\u000bCHANGED");
  const { fn } = rig({
    write: () => "https://github.com/acme/widget/issues/7#issuecomment-1",
    read: () => JSON.stringify({ comments: [{ id: 1, body: stored }] }),
  });
  const forge = createForge(ghDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, sent));
  assert(
    err !== undefined && /write failed/.test(err),
    `a genuine content change alongside the normalisation is still refused (${String(err).slice(0, 100)})`,
  );
}

{
  // GitHub's storage normalisation is not a licence to accept a GitLab rewrite:
  // the GitLab write reply is the stored text, and a missing control is a real
  // difference unless that forge is known to remove it.
  const sent = "alpha\u0007bravo";
  const stored = "alphabravo";
  const { fn } = rig({
    write: () => JSON.stringify({ id: 1, body: stored, created_at: "2026-01-01T00:00:00Z" }),
    read: () => JSON.stringify([{ id: 1, body: stored, author: { username: "bot" } }]),
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, sent));
  assert(
    err !== undefined && /write failed/.test(err),
    `GitLab control removal remains a genuine difference (${String(err).slice(0, 100)})`,
  );
}

{
  // The tolerance is for the forge's ASCII controls, not a general whitespace
  // or invisible-character rewrite.
  for (const [sent, stored, label] of [
    ["a\tb", "ab", "a tab"],
    ["a\u00a0b", "ab", "NBSP"],
    ["a\u200bb", "ab", "ZWSP"],
    ["a ", "a", "a trailing space"],
  ] as Array<[string, string, string]>) {
    const back = await readBackStoredText("issue comment", sent, () => stored);
    assert(back.ok === false, `${label} remains a genuine difference`);
  }
}

{
  const preserved = await readBackStoredText("issue comment", "a\u0007b", () => "a\u0007b");
  assert(preserved.ok === true, "a forge that preserved the controls still confirms exactly");
  for (const [sent, stored, label] of [
    ["ab", "a\u0007b", "an inserted control"],
    ["a\u0007b", "a\u0008b", "a substituted control"],
  ] as Array<[string, string, string]>) {
    const back = await readBackStoredText("issue comment", sent, () => stored);
    assert(back.ok === false, `${label} in the stored text is still refused`);
  }
}

{
  // Removing a control can expose a trailing newline; normalise in storage order.
  for (const [sent, stored, label] of [
    ["a\n\u0007", "a\n", "a newline before a removed control"],
    ["a\n\u0007", "a", "a newline and removed control at the end"],
  ] as Array<[string, string, string]>) {
    const back = await readBackStoredText("issue comment", sent, () => stored);
    assert(back.ok === true, `${label} is confirmed after transport normalisation`);
  }
}

{
  // Control removal must not turn a stored path reference into a confirmed body.
  const back = await readBackStoredText("issue comment", "@/x/\u000bbody", () => "@/x/body");
  assert(
    back.ok === false && /path reference/.test(back.reason ?? ""),
    `a stored path token remains a failed write after control removal (${String(back.reason)})`,
  );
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
  // reason — and an empty answer must never be read as "the forge stored an empty
  // body", which would be a false failed write.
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
  assert(
    pr !== undefined && pr.number === 17,
    "a PR create whose read-back cannot run still reports its row",
  );
}

// ── AC2: a thread page whose NEWEST row is a stranger's still confirms our post ──

{
  // A comment posted by another author while the confirmation is in flight puts their
  // row on top of ours. Comparing only the newest row would call our good post a
  // failed write, and a false failure costs a public post: the caller retries and
  // publishes the same text twice. The post's own row matching is the write confirmed.
  const body = "the body we posted";
  const { fn } = rig({
    write: () => "https://gitlab.com/acme/widget/-/issues/7#note_1",
    read: () =>
      JSON.stringify([
        { id: 1, body, author: { username: "bot" } },
        { id: 2, body: "@acme/team", author: { username: "someone-else" } },
      ]),
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, body));
  assert(
    err === undefined,
    `a foreign comment newer than ours is NOT a failed write (${String(err).slice(0, 70)})`,
  );
}

{
  // A foreign row with the sent text must not hide this post's stored pointer.
  const body = "the body we posted";
  const { fn } = rig({
    write: () => "https://gitlab.com/acme/widget/-/issues/7#note_1",
    read: () =>
      JSON.stringify([
        { id: 1, body: POINTER, author: { username: "bot" } },
        { id: 2, body, author: { username: "someone-else" } },
      ]),
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, body));
  assert(
    err !== undefined && /path reference/.test(err),
    `a foreign matching row does not hide the post's own path reference (${String(err).slice(0, 80)})`,
  );
}

{
  // …and when NO row of the page equals what was sent, it stays a failed write that
  // carries both lengths — the page being large is not an excuse for a lost body.
  // The write's own reply carries NO body here (a bare URL line), so the verdict can
  // only come from the thread read the fixture answers.
  const { fn } = rig({
    write: () => "https://gitlab.com/acme/widget/-/issues/7#note_1",
    read: () =>
      JSON.stringify([
        { id: 1, body: "one stranger", author: { username: "a" } },
        { id: 2, body: "another stranger", author: { username: "b" } },
      ]),
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, "the body we posted"));
  assert(
    err !== undefined && /write failed/.test(err) && /sent 18 characters, stored 16/.test(err),
    `no row matching is a failed write carrying both lengths (${String(err).slice(0, 90)})`,
  );
}

{
  // A stored path token as the page's newest row still fails the write: a long thread
  // does not hide the pointer that is the original defect.
  const { fn } = rig({
    write: () => "https://gitlab.com/acme/widget/-/issues/7#note_1",
    read: () =>
      JSON.stringify([
        { id: 1, body: "the prose", author: { username: "bot" } },
        { id: 2, body: POINTER, author: { username: "bot" } },
      ]),
  });
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueComment(7, "a body that is not on the page"));
  assert(
    err !== undefined && /write failed/.test(err) && /path reference/.test(err),
    `a page whose newest row is a stored pointer is a failed write (${String(err).slice(0, 80)})`,
  );
}

// ── AC2: a created issue that answers no description is a named SKIP, not an error ──

{
  // The bug this row pins: `issueCreate` THREW when the created issue's read-back
  // answered no description, so an issue that exists on the forge was reported as a
  // CREATE ERROR — and a caller that retries a create error files a DUPLICATE in
  // public. The view answers a row carrying no description field at all (the forge
  // said nothing usable), and that must read as filed, with the skip traced.
  const { fn, calls } = rig({
    write: () => "https://github.com/acme/widget/issues/42\n",
    read: () => JSON.stringify({ number: 42, title: "T", state: "OPEN" }),
  });
  const forge = createForge(ghDetection("acme", "widget"), { execFn: fn });
  let threw: string | undefined;
  let made: { number?: number } | undefined;
  try {
    made = await forge.issueCreate("T", "the body");
  } catch (e) {
    threw = (e as Error).message;
  }
  assert(
    threw === undefined && made?.number === 42,
    `a description-less created issue reports the issue as filed (${String(threw).slice(0, 70)})`,
  );
  assert(calls.length > 0, "…and the create itself went out");
}

{
  // …while a created issue whose stored description DIFFERS from what was sent stays
  // a failed write: the skip above is for a read that said nothing, never for one that
  // said something else.
  const { fn } = rig({
    write: () => "https://github.com/acme/widget/issues/42\n",
    read: () => JSON.stringify({ body: "what the forge kept instead", description: "x" }),
  });
  const forge = createForge(ghDetection("acme", "widget"), { execFn: fn });
  const err = await refusalOf(() => forge.issueCreate("T", "the body that was sent"));
  assert(
    err !== undefined && /write failed/.test(err) && /characters/.test(err),
    `a created issue whose stored description differs is still a failed write (${String(err).slice(0, 80)})`,
  );
}

process.exit(exit);
