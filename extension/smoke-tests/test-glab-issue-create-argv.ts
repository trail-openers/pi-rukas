#!/usr/bin/env bun
/**
 * #2345 — the GitLab issue create must carry the body as ONE argv element.
 *
 * The defect: the builder emitted the shell string
 * `glab issue create -t <title> -d '@<bodyFile>' …`. `glab issue create -d` takes
 * its value literally — it has no `@file` convention (only `glab api`'s `--field`
 * expands `@`) — and the temp path it was handed was the adapter's own scratch
 * file, so every GitLab issue the drivers filed carried `@/tmp/forge-create-…
 * /body.md` as its description. Nothing downstream could see it: glab accepted the
 * literal string, filed the issue and printed a URL, so every parse and mapper test
 * passed unchanged. The only detector is the emitted argv, which is pinned here.
 *
 * The transport mirrors the MR create (#2342): the body is ONE argv element of the
 * inline `-d`, which every `glab` in the supported range lists. `--description-file`
 * is deliberately NOT used — it exists only from 1.115.0, while the floor is
 * 1.89.0 (`lib/glab-flags-pinned.ts`).
 *
 * What is pinned: the argv itself, the no-`@`-operand invariant, the flags against
 * the pinned glab set, the empty/`-` body refusal, the plain-URL reply, and the
 * `PI_ENSEMBLE_GLAB_ISSUE_CREATE="0"` arm that puts the old command back byte for
 * byte (a known-broken baseline, kept only for comparison).
 */

import { createForge, forgeCommands } from "../src/forge.ts";
import type { ForgeDetection } from "../src/forge-detect.ts";
import type { ForgeExecFn } from "../src/forge-types.ts";
import { glDetection, GL_ISSUE } from "./forge-fixtures.ts";
import { argvOf, cmdOf } from "./lib/glab-calls.ts";
import { GLAB_FLAGS } from "./lib/glab-flags-pinned.ts";
import { issueReplyRows, runReplyBattery } from "./lib/gl-create-reply-rows.ts";
import { withEnv } from "./lib/env-scope.ts";

let exit = 0;
function assert(cond: unknown, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

interface Call {
  cmd: string;
  argv?: string[];
  opts?: { env?: Record<string, string> };
}

/** The last body a recorder saw handed to a create, so its read-back can echo it. */
let lastBody: string | undefined;

/** Records every exec call — the command string AND the argv, if one was given. */
function recorder(stdout: string): { fn: ForgeExecFn; calls: Call[] } {
  const calls: Call[] = [];
  const fn: ForgeExecFn = async (cmd, opts) => {
    const argv = opts?.argv as string[] | undefined;
    const key = argv ? [cmd, ...argv].join(" ") : cmd;
    // #2936 — the create's reply is the URL line, but the write's VERDICT comes
    // from the created issue's own view, and that read must answer with the bytes
    // this create was handed (or, for the pointer-shaped rows, the pointer itself
    // — which is what makes a path-instead-of-text create a failed write).
    if (/issue view \d+ --output json/.test(key)) {
      // The create's row carries no description (neither CLI's create answers one),
      // and the adapter's baseline for the comparison is that row's `body` — the
      // bytes the transport carried. Answering the view with something else would be
      // the fake disagreeing with itself, so the two always carry the same text.
      return {
        stdout: JSON.stringify({
          ...GL_ISSUE,
          title: TITLE,
          description: lastBody ?? "",
          body: lastBody ?? "",
        }),
      };
    }
    const d = argv?.[argv.indexOf("-d") + 1];
    if (d !== undefined) lastBody = d;
    calls.push({ cmd, argv, opts: opts as Call["opts"] });
    return { stdout };
  };
  return { fn, calls };
}

/** Undo `shq` on one emitted token: one it left bare IS the string; a quoted one
 *  is the string with the `'\\''` escapes put back. */
function unshq(token: string | undefined): string | undefined {
  if (token === undefined) return undefined;
  if (!token.startsWith("'")) return token;
  return token.slice(1, -1).replaceAll("'\\''", "'");
}

const TITLE = "feat(glab): file the issue";
/** A body that cannot be confused with a path: a leak of it into a shell string,
 *  or of a path into its place, is loud in every assertion below. */
const BODY = "## Summary\n\n- a body with 'quotes', \"doubles\" and $(not-a-subshell)\n";
const ISSUE_URL = "https://gitlab.com/acme/widget/-/issues/42\n";

/** The flags `glab issue create` lists — the pinned set, not a copy of it. */
const ISSUE_CREATE_FLAGS = GLAB_FLAGS["issue create"];

// ── 1. the builder: argv form, real flags only, no `@` anywhere ─────────────

{
  const built = forgeCommands.issueCreateCmd("gitlab", TITLE, BODY, ["bug", "kind: x"]);
  assert(built.cmd === "glab", `cmd is the executable, not a shell string (${built.cmd})`);
  assert(Array.isArray(built.argv), "argv is given");
  const argv = built.argv ?? [];
  assert(argv[0] === "issue" && argv[1] === "create", `subcommand comes first (${argv.join(" ")})`);
  const at = (flag: string): string | undefined => argv[argv.indexOf(flag) + 1];
  assert(at("-t") === TITLE, `-t carries the title verbatim (got ${String(at("-t"))})`);
  assert(at("-d") === BODY, `-d carries the body as ONE argv element (got ${String(at("-d"))})`);
  assert(
    argv.filter((a) => a === "-d").length === 1,
    "-d appears exactly once — the body is one element, not two",
  );
  assert(
    argv.filter((a) => a === "-l").length === 1 && at("-l") === "bug,kind: x",
    `-l carries the comma-joined labels once, one argv element for the whole list (got ${String(at("-l"))})`,
  );
  assert(
    !argv.some((a) => a.startsWith("@")),
    `no argv token starts with '@' — that was the defect (${argv.filter((a) => a.startsWith("@")).join(" ")})`,
  );
  assert(
    !argv.some((a) => a.includes("--description-file")),
    "no --description-file: it exists only from glab 1.115.0 and the floor is 1.89.0",
  );
  assert(
    !argv.some((a) => a === "--output" || a === "json"),
    "no --output json — glab issue create prints the URL as plain text",
  );
  assert(
    ISSUE_CREATE_FLAGS !== undefined &&
      !argv.some((a) => a.startsWith("-") && !ISSUE_CREATE_FLAGS.has(a)),
    `every flag is one issue create supports (${argv.filter((a) => a.startsWith("-")).join(" ")})`,
  );
  const bodyElems = argv.filter((a) => a.includes("not-a-subshell"));
  assert(
    bodyElems.length === 1 && bodyElems[0] === BODY,
    "the body appears once, and only as the single -d value",
  );
  const noLabels = forgeCommands.issueCreateCmd("gitlab", TITLE, BODY);
  assert(
    !(noLabels.argv ?? []).includes("-l"),
    `no labels means no -l at all, not an empty value (${(noLabels.argv ?? []).join(" ")})`,
  );
  const gh = forgeCommands.issueCreateCmd("github", TITLE, "/tmp/b", ["bug"]);
  assert(
    gh.argv === undefined && gh.cmd.includes("--body-file /tmp/b"),
    `the GitHub builder keeps its unchanged shell string (${gh.cmd})`,
  );
}

// ── 2. the adapter: exec gets the argv, and the body is checked first ───────

{
  const { fn, calls } = recorder(ISSUE_URL);
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const issue = await forge.issueCreate(TITLE, BODY, { labels: ["bug"] });
  const call = calls.find((c) => c.cmd === "glab");
  assert(
    call !== undefined,
    `the create ran as an argv exec of \`glab\` (${JSON.stringify(calls.map((c) => c.cmd))})`,
  );
  const argv = call?.argv ?? [];
  assert(argv.includes("-d"), "the exec carried the -d argv element");
  assert(
    argv.filter((a) => a === BODY).length === 1,
    "the exec's -d value is exactly the bytes it was handed",
  );
  assert(
    !argv.some((a) => a.startsWith("@")),
    `no exec'd argv token starts with '@' (${argv.filter((a) => a.startsWith("@")).join(" ")})`,
  );
  assert(
    calls.every((c) => !c.cmd.includes("not-a-subshell") && !c.cmd.includes("## Summary")),
    "no logged command string carries the body",
  );
  assert(
    calls.every((c) => !/(^|\s)@(\/|\.)/.test(c.cmd)),
    "no logged command string carries an @-prefixed operand",
  );
  assert(issue.number === 42, `the number comes from the URL line glab prints (${issue.number})`);
  assert(issue.url === ISSUE_URL.trim(), `the url is that line (got ${issue.url})`);
  // The create must be told nobody is here, exactly as the MR create is: `CI=1`
  // and `GIT_TERMINAL_PROMPT=0` are the flags glab's prompt library and git
  // respect, and the explicit env is also what carries the run's own credentials
  // (test-glab-mr-create-creds-2342.ts pins the MR side). Removing the `{ env }`
  // from the argv arm's run call fails this row.
  const env = (call as { opts?: { env?: Record<string, string> } }).opts?.env;
  assert(env !== undefined, "the create is given an explicit env");
  assert(env?.CI === "1", `the env says non-interactive (CI=${String(env?.CI)})`);
  assert(
    env?.GIT_TERMINAL_PROMPT === "0",
    `and git is told not to prompt (GIT_TERMINAL_PROMPT=${String(env?.GIT_TERMINAL_PROMPT)})`,
  );
}

// ── 3. the reply read: plain URL in, everything else refused ────────────────

{
  const noisy = `Creating issue for acme/widget\n${ISSUE_URL}`;
  const { fn } = recorder(noisy);
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  const issue = await forge.issueCreate(TITLE, BODY);
  assert(issue.number === 42, `the URL line wins over the progress line (${issue.number})`);
}

{
  // The mapper on this forge tolerates BOTH reply shapes — a bare URL line and a
  // JSON row (`mapGlIssue`) — because a real `glab issue create` prints the URL and
  // a future one may not. What must NEVER happen is a silent number 0: every row
  // below is a reply from which no number can be read, and each must refuse.
  const { fn } = recorder('{"not": "a row"}');
  const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
  let rejected: Error | undefined;
  await forge.issueCreate(TITLE, BODY).catch((e) => {
    rejected = e as Error;
  });
  assert(
    rejected !== undefined &&
      /could not parse|no issue URL/.test(String(rejected?.message)),
    `a JSON row with no number refuses by name (${String(rejected?.message).slice(0, 70)})`,
  );

  // A JSON row that DOES carry `iid` is the tolerated shape, and the number it
  // reports is the forge's, not a guess.
  const { fn: jsonFn } = recorder(JSON.stringify(GL_ISSUE));
  const forgeJson = createForge(glDetection("acme", "widget"), { execFn: jsonFn });
  const mapped = await forgeJson.issueCreate(TITLE, BODY);
  assert(mapped.number === 42, `a JSON row still maps through mapGlIssue (${mapped.number})`);

  const prose = `Warning: this duplicates https://gitlab.com/acme/widget/-/issues/99 already\n`;
  const { fn: proseFn } = recorder(prose);
  const forgeProse = createForge(glDetection("acme", "widget"), { execFn: proseFn });
  // The read is anchored: a line must BE the issue URL to be the answer, not
  // merely mention one. The unanchored read found `/issues/99` inside this
  // sentence with `parsePrNumberFromResponse` and reported an issue this create
  // never opened — the number the warning mentioned, in a reply that printed no
  // URL at all. So a mention-only reply is a named refusal.
  let rejectedProse: Error | undefined;
  await forgeProse.issueCreate(TITLE, BODY).catch((e) => {
    rejectedProse = e as Error;
  });
  assert(
    rejectedProse !== undefined && /no issue URL|could not parse/.test(String(rejectedProse?.message)),
    `a prose line MENTIONING an issue URL is not accepted (${String(rejectedProse?.message).slice(0, 70)})`,
  );

  // …and when a real URL line also appears, the number is THAT one — the last
  // line that IS a URL — not the number the prose mentioned.
  const { fn: bothFn } = recorder(
    `Warning: see https://gitlab.com/acme/widget/-/issues/99\n${ISSUE_URL}`,
  );
  const forgeBoth = createForge(glDetection("acme", "widget"), { execFn: bothFn });
  const readBoth = await forgeBoth.issueCreate(TITLE, BODY);
  assert(
    readBoth.number === 42 && readBoth.url === ISSUE_URL.trim(),
    `only the line that IS the URL is read, and the LAST such line wins (got ${readBoth.number} ${readBoth.url})`,
  );

  const { fn: junkFn } = recorder("some other output\n");
  const forgeJunk = createForge(glDetection("acme", "widget"), { execFn: junkFn });
  let rejectedJunk: Error | undefined;
  await forgeJunk.issueCreate(TITLE, BODY).catch((e) => {
    rejectedJunk = e as Error;
  });
  assert(
    rejectedJunk !== undefined &&
      /could not parse|no issue URL/.test(String(rejectedJunk?.message)),
    `no parseable number is a named refusal, never number 0 (${String(rejectedJunk?.message).slice(0, 70)})`,
  );
}

// ── 3b. the anchored read, over the shared battery for BOTH transports ─────

// The three constructs the anchor is made of — the line trim, the one URL
// KIND the pattern names, and `pop` (the LAST URL line, not the first) —
// each have a row here that fails when that construct is mutated, and the
// same battery runs the MR create's mirror in `test-glab-mr-create-argv.ts`.
await runReplyBattery("issue", issueReplyRows(), assert);

// ── 4. an empty body refuses BEFORE the command is built ────────────────────

{
  for (const body of ["", "   \n\t ", "-"]) {
    const { fn, calls } = recorder(ISSUE_URL);
    const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
    let rejected: Error | undefined;
    await forge.issueCreate(TITLE, body).catch((e) => {
      rejected = e as Error;
    });
    assert(
      rejected !== undefined && /empty|dash/i.test(String(rejected?.message)),
      `body ${JSON.stringify(body)} is refused by name (${String(rejected?.message).slice(0, 70)})`,
    );
    assert(calls.length === 0, `and nothing was exec'd for body ${JSON.stringify(body)}`);
  }
}

// ── 5. the switch off puts the old command back, byte for byte ──────────────

{
  await withEnv({ PI_ENSEMBLE_GLAB_ISSUE_CREATE: "0" }, async () => {
    // The pre-fix builder, transcribed from origin/main at this PR's base, is the
    // baseline: the switch's contract is that `"0"` IS those bytes.
    const originMainOffArmBuilder = (title: string, bodyFile: string, labels: string[]): string =>
      `glab issue create -t ${title} -d @${bodyFile}${labels.length ? ` --label ${labels.join(",")}` : ""}`;

    const { fn, calls } = recorder(ISSUE_URL);
    const forge = createForge(glDetection("acme", "widget"), { execFn: fn });
    await forge.issueCreate("Title", BODY, { labels: ["bug"] });
    const offArm = calls.find((c) => c.cmd.startsWith("glab issue create"))?.cmd;
    assert(offArm !== undefined, `the off arm ran a shell string (${JSON.stringify(calls.map((c) => c.cmd))})`);
    assert(
      calls.every((c) => c.argv === undefined),
      `the off arm ran with no argv — the pre-fix path had none (got ${JSON.stringify(calls.map((c) => c.argv))})`,
    );
    const emitted = offArm ?? "";
    assert(
      !emitted.includes("not-a-subshell") && !emitted.includes("## Summary"),
      `the body is NOT shell text on the off arm (${emitted.slice(0, 90)})`,
    );
    const bodyFile = unshq(emitted.match(/ -d @(\S+)/)?.[1]);
    assert(
      bodyFile !== undefined && bodyFile.endsWith("/body.md"),
      `the off arm still names the adapter's temp body file behind '-d @' — that IS the bug (${String(bodyFile).slice(0, 60)})`,
    );
    const expected = originMainOffArmBuilder("Title", bodyFile ?? "", ["bug"]);
    assert(
      emitted === expected,
      `byte-identical to the origin/main builder for the same inputs\n  got      ${emitted}\n  expected ${expected}`,
    );
  });

  await withEnv({ PI_ENSEMBLE_GLAB_ISSUE_CREATE: undefined }, async () => {
    const modern = forgeCommands.issueCreateCmd("gitlab", "T", "the body");
    assert(modern.cmd === "glab", "unset is the fixed argv path");
  });
  await withEnv({ PI_ENSEMBLE_GLAB_ISSUE_CREATE: "1" }, async () => {
    const modern = forgeCommands.issueCreateCmd("gitlab", "T", "the body");
    assert(modern.cmd === "glab", '"1" is the fixed argv path too');
  });
  await withEnv({ PI_ENSEMBLE_GLAB_ISSUE_CREATE: "false" }, async () => {
    const modern = forgeCommands.issueCreateCmd("gitlab", "T", "the body");
    assert(modern.cmd === "glab", '"false" leaves it on — only the literal "0" turns it off');
  });
}

// ── 6. the pinned-set row: the gate sees the argv the builder emits ─────────

{
  const built = forgeCommands.issueCreateCmd("gitlab", "T", "the body", ["bug", "kind: x"]);
  const argv = argvOf({ cmd: cmdOf(built), argv: built.argv });
  const flags = argv.filter((a) => a.startsWith("-"));
  assert(
    flags.includes("-t") && flags.includes("-d") && flags.includes("-l"),
    `the gate's row for issue create carries its three flags (${flags.join(" ")})`,
  );
  assert(
    ISSUE_CREATE_FLAGS !== undefined && flags.every((f) => ISSUE_CREATE_FLAGS.has(f)),
    `every emitted flag is in the pinned set (${flags.filter((f) => !ISSUE_CREATE_FLAGS?.has(f)).join(" ")})`,
  );
  assert(
    ISSUE_CREATE_FLAGS !== undefined && !ISSUE_CREATE_FLAGS.has("--description-file"),
    "the pinned set does not carry --description-file: the builder emits -d, which every version has",
  );
}

console.log(`\n${exit === 0 ? "glab issue create green" : "glab issue create RED"} — exit ${exit}`);
process.exit(exit);
