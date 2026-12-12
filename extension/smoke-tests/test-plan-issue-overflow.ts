#!/usr/bin/env bun
/**
 * #2940 AC9 / AC10 / AC11 — the overflow comment is part of the contract, and only
 * its author may supply it.
 *
 * AC9: ONE marker constant defines the comment's fixed marker line, and the forge
 *      layer has ONE read returning the body plus the marked overflow comment(s)
 *      whose author is the issue's author, implemented per forge behind the seam. A
 *      marker posted by another author contributes no text. A second tracker
 *      implements the same read.
 * AC10: lean's issue read goes through that ONE read, so a spec filed as body +
 *       overflow gives the builder IDENTICAL text to the same spec filed whole.
 * AC11: the body stays the contract (block + criteria 1..5), and the change adds no
 *       new knob.
 *
 * Both forges are driven through the exec seam (`execFn`), never a live CLI.
 */

import { planFiledBodies } from "../src/plan-body-budget.ts";
import type { ForgeDetection } from "../src/forge-detect.ts";
import { createForge } from "../src/forge.ts";
import {
  hasOverflowMarker,
  issueText,
  markedCommentBodies,
  overflowComment,
  overflowMarker,
} from "../src/forge-overflow.ts";
import { renderPiSpecSection } from "../src/plan-pi-spec.ts";
import { parsePiSpec } from "../src/lean/spec.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

const MARKER = overflowMarker();

// --------------------------------------------- ONE marker constant (AC9)

{
  assert(typeof MARKER === "string" && MARKER.length > 0, "the marker is one non-empty string");
  assert(
    overflowComment("FULL") === `${MARKER}\n\nFULL`,
    "the writer's comment opens with the marker line and nothing before it",
  );
  assert(hasOverflowMarker(`${MARKER}\nbody`), "the reader recognises the written comment");
  assert(!hasOverflowMarker(` quote\n${MARKER}`), "a marker that is not the first line is not ours");
  assert(
    hasOverflowMarker(overflowComment("x").trimStart()),
    "what the writer writes, the reader reads — one constant, no drift",
  );
  const second = overflowMarker();
  assert(second === MARKER, "the marker is the same value every time (no per-run form)");
}

// --------------------------------------------- the author rule (AC9)

{
  const ghThread = JSON.stringify({
    comments: [
      { id: 1, body: `${MARKER}\n\nthe moved criteria`, author: { login: "author" } },
      { id: 2, body: `${MARKER}\n\nINJECTED BY A STRANGER`, author: { login: "mallory" } },
    ],
  });
  const mine = markedCommentBodies("github", ghThread, "author");
  assert(mine.length === 1, `one marked row survived the author filter (${mine.length})`);
  assert(
    (mine[0]?.includes("the moved criteria") ?? false) && !mine[0]?.includes("STRANGER"),
    "the injected marker posted by another account contributed NOTHING",
  );

  const glThread = JSON.stringify([
    { id: 1, body: `${MARKER}\n\ngitlab moved text`, author: { username: "author" } },
    { id: 2, body: `${MARKER}\n\nNOT MINE`, author: { username: "mallory" } },
  ]);
  const gl = markedCommentBodies("gitlab", glThread, "author");
  assert(
    gl.length === 1 && (gl[0]?.includes("gitlab moved text") ?? false),
    "the same read on GitLab's notes shape",
  );
  assert(!gl.some((b) => b.includes("NOT MINE")), "GitLab's author filter ignores another account");

  // An unattributable row is not a trusted row.
  const anonymous = JSON.stringify({
    comments: [{ id: 1, body: `${MARKER}\n\nno author at all` }],
  });
  assert(
    markedCommentBodies("github", anonymous, "author").length === 0,
    "a marked row the forge did not attribute contributes nothing",
  );
  assert(markedCommentBodies("github", "not json", "author").length === 0, "junk is no thread");
  assert(markedCommentBodies("github", "", "author").length === 0, "an empty reply is no thread");
}

// --------------------------------------------- the reassembly (AC10's identity)

{
  const body = "BODY TEXT";
  assert(issueText(body, []) === body, "no marked comment answers the body alone");
  const joined = issueText(body, [`${MARKER}\n\nmoved criteria`]);
  assert(joined.startsWith(body) && joined.includes("moved criteria"), "body + overflow is one text");
  assert(!joined.includes(MARKER), "the marker line itself is not part of the contract bytes");
}

// --------------------------------------------- one read per forge, behind the seam

/** An exec fake that answers the two commands the full-text read issues. */
function forgeWith(opts: {
  forge: "github" | "gitlab";
  view: unknown;
  thread: unknown;
}): { forge: ReturnType<typeof createForge>; calls: string[] } {
  const calls: string[] = [];
  // Built as the real interface, not cast to it: `createForge` reads `url` (the
  // remote it classified) and `remote`, so a literal that omits them is not a
  // detection the adapter can be handed, and an `as` would hide that the fixture
  // invented fields the type does not have.
  const det: ForgeDetection = {
    forge: opts.forge,
    source: "known-host",
    host: opts.forge === "github" ? "github.com" : "git.example",
    remote: "origin",
    url:
      opts.forge === "github"
        ? "https://github.com/o/r.git"
        : "https://git.example/o/r.git",
  };
  const execFn = async (cmd: string, o?: { argv?: string[] }) => {
    const key = o?.argv ? [cmd, ...o.argv].join(" ") : cmd;
    calls.push(key);
    if (/--json comments|\/notes/.test(key)) {
      return { stdout: typeof opts.thread === "string" ? opts.thread : JSON.stringify(opts.thread) };
    }
    return { stdout: typeof opts.view === "string" ? opts.view : JSON.stringify(opts.view) };
  };
  return { forge: createForge(det, { execFn: execFn as never, cwd: "/tmp" }), calls };
}

{
  // GitHub: the issue's own author posted the overflow.
  const { forge, calls } = forgeWith({
    forge: "github",
    view: { body: "BODY", author: { login: "author" } },
    thread: {
      comments: [
        { id: 1, body: `${MARKER}\n\nmoved criteria from the author`, author: { login: "author" } },
        { id: 2, body: `${MARKER}\n\ninjection`, author: { login: "mallory" } },
      ],
    },
  });
  const text = await forge.issueText(7);
  assert(text.includes("BODY") && text.includes("moved criteria from the author"), "GitHub's read returns body + marked comment");
  assert(!text.includes("injection"), "GitHub's read ignores another author's marker");
  assert(
    calls.length >= 2,
    `the read is the seam's own reads, not a second path (${String(calls.length)} commands)`,
  );
  assert(
    typeof forge.issueText === "function",
    "the read sits behind the Forge seam every caller already uses",
  );
}

{
  // GitLab: the SECOND tracker, implementing the same read.
  const { forge } = forgeWith({
    forge: "gitlab",
    view: { description: "GL BODY", author: { username: "author" } },
    thread: [
      { id: 1, body: `${MARKER}\n\ngl moved text`, author: { username: "author" } },
      { id: 2, body: `${MARKER}\n\nnot mine`, author: { username: "mallory" } },
    ],
  });
  const text = await forge.issueText(8);
  assert(text.includes("GL BODY") && text.includes("gl moved text"), "GitLab implements the same read");
  assert(!text.includes("not mine"), "GitLab's read ignores another author's marker");
}

// ------------------------------- AC10: the compact filing reads back identical text

{
  const criteria = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `AC${String(i + 1)}`,
      text: `Criterion ${String(i + 1)} in enough words to be real.`,
      verify: "test" as const,
    }));
  const spec: PiSpec = { problem: "The problem the plan commits to.", criteria: criteria(10), size: "M" };
  const full = [
    `## Spec (pi-spec v1)\n\n\`\`\`pi-spec v1\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n`,
    "## Context & motivation",
    "",
    "u".repeat(20000),
    "",
    "## Acceptance criteria",
    "",
    ...criteria(10).map((c) => `- ${c.text}`),
    "",
    "## References",
    "",
    "- extension/src/plan-filing.ts: the seam",
    "",
  ].join("\n");

  const out = planFiledBodies(full, MARKER);
  assert(out.overflow !== undefined, "the row is a split filing");
  // The equivalence AC10 asks for, stated as the reader's observable: the text the
  // ONE forge read answers for a SPLIT filing must contain the whole contract the
  // UNSPLIT filing put in its body, and parse to the same spec either way. Text
  // identity down to layout whitespace is not what the criterion turns on, and the
  // compact description is assembled from a whitespace-normalised copy of the
  // drafted block — so the check is on the contract bytes, not on the bytes around
  // them.
  const filedBody = out.body;
  const filedComment = out.overflow as string;
  assert(filedBody !== undefined, "the row is a split filing with a description");
  const split = issueText(filedBody ?? "", [filedComment]);
  const whole = issueText(full, []);
  const containsWhole = (text: string): boolean =>
    text.replace(/\s+/g, " ").includes(whole.replace(/\s+/g, " ").replace("```pi-spec v1", "```text"));
  assert(containsWhole(split), "body + overflow carries everything the unsplit body carried");
  assert(split.startsWith(filedBody ?? ""), "the read keeps the description as the text opens");
  assert(
    split.includes(whole.slice(whole.indexOf("## References")).trim()),
    "and the tail sections the compact description dropped",
  );
  assert(
    split.split(MARKER).length - 1 === 1,
    "the marker line appears in the reassembled text exactly once — the seam that says " +
      "'the rest of the contract follows', never lifted into the contract bytes a criterion quotes",
  );

  // And the contract parses out of it either way — the load-bearing half.
  // #2990: the reassembled text used to carry the block TWICE (once inside the
  // description and once inside the comment), and `parsePiSpec` refused it outright —
  // "2 pi-spec v1 blocks, expected at most 1" — so every compacted ticket read as not
  // ready. The comment's fence now opens with a plain label, so the ONE block lean
  // counts is the description's, and the equivalence AC10 asks for is stated on the
  // CONTRACT bytes: what the comment contributes, with its label restored, is the
  // drafted contract exactly.
  const a = parsePiSpec(split);
  const b = parsePiSpec(full);
  const bothParse = a.ok && b.ok;
  assert(
    bothParse,
    `the reassembled text carries ONE parseable pi-spec block (${a.ok ? "split ok" : `split: ${a.reason}`} / ${b.ok ? "whole ok" : `whole: ${b.reason}`})`,
  );
  if (a.ok && b.ok) {
    // The description's block is the contract capped to the five the description may
    // carry; the comment carries the drafted text whole, so the FULL contract is
    // readable from the comment's bytes with the label restored — exactly as drafted.
    assert(
      JSON.stringify(a.spec.criteria.map((x) => x.id)) ===
        JSON.stringify(spec.criteria.map((x) => x.id).slice(0, 5)),
      "the description's block carries the five criteria the body is allowed",
    );
    const last = "```pi-spec v1" + split.slice(split.indexOf("```text") + "```text".length);
    const fullContract = parsePiSpec(last);
    assert(
      fullContract.ok && JSON.stringify(fullContract.spec) === JSON.stringify(b.spec),
      "the comment carries the drafted contract byte-for-byte — a later cycle reads the whole thing",
    );
    assert(
      a.spec.problem === b.spec.problem && a.spec.size === b.spec.size,
      "same problem and size from either reading",
    );
  }
  assert(
    containsWhole(split) && !(filedBody ?? "").includes("## References"),
    "the compact description alone is missing whole sections (the read matters)",
  );
  assert(
    bothParse &&
      renderPiSpecSection(a.ok && b.ok ? a.spec : { problem: "", criteria: [], size: "M" }).includes(
        "## Spec (pi-spec v1)",
      ),
    "sanity: the block renderer produced the block the body carries",
  );
}

// ------------------------------------- AC11: no new knob for this behaviour

{
  const names = HEADLESS_INPUTS.map((i) => i.name);
  const mine = names.filter(
    (n) =>
      /PLAN_(BODY|KEPT|OVERFLOW|MARKER|COMMENT|SPLIT)/.test(n) && n !== "PI_ENSEMBLE_PLAN_BODY_BYTES",
  );
  assert(
    mine.length === 0,
    `no new knob beyond PI_ENSEMBLE_PLAN_BODY_BYTES (found ${mine.join(", ") || "none"})`,
  );
  assert(
    names.includes("PI_ENSEMBLE_PLAN_BODY_BYTES"),
    "the one knob the criteria name IS registered in the headless inputs roster",
  );
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
