import {
  TERM,
  cleanup,
  commitOne,
  inspectWith,
  inspectWithList,
  isPatchRead,
  listPath,
  passThrough,
  pushCommand,
  recorder,
  reset,
  unreadableListPath,
} from "./lib/hygiene-range-rig.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** The scratch list's path, exported so a row can name the list the rig installed. */
const SCRATCH_LIST = listPath;

/**
 * A denylisted host term, assembled. It is the rig's own term, so the rig's scratch list
 * contains it and no other list on the machine does.
 */
const HOST = TERM;

// ── 1. A refusal over a range whose commits carry the term quotes no term anywhere.
//
// The scan reads the commits' MESSAGES as well as their added lines, so a leak from
// either source has to be caught by the same assertion: the message reaches the
// transcript, and a refusal built off one would print the word it exists to suppress.
// The term is a FILE NAME component and appears in prose in both messages.
{
  await reset();
  await commitOne(
    `pkg/${HOST}.txt`,
    `endpoint = ${HOST}\nother = ${HOST}\n`,
    `chore: point the client at the ${HOST} config`,
  );
  await commitOne("docs/notes.md", `see ${HOST} for the host\n`, `docs: mention the ${HOST} host`);
  const verdict = await inspectWith(pushCommand(), passThrough);
  assert(verdict !== undefined, "the push is refused");
  assert(verdict?.verdict.kind === "denylist", "and the verdict is the content one");
  const whole = `${verdict?.reason ?? ""} ${verdict?.verdict.location ?? ""}`;
  assert(
    !whole.includes(HOST),
    `no part of the refusal contains the term (${whole.slice(0, 200)})`,
  );
  assert(!/example-private/i.test(whole), "and no fragment of it survives to be reassembled");
  // WHICH surface answers first is the scan's ordering, not this row's contract, so the
  // assertion is that the refusal names a surface an operator can go and read — a commit
  // message carries its sha, an added line carries its path. What it must never carry is
  // the term.
  const loc = verdict?.verdict.location ?? "";
  assert(
    /commit message \([0-9a-f]{7,}\)|added lines \([0-9a-f]{7,}, [^)]+\)/.test(loc),
    `the refusal still names a readable surface (${loc})`,
  );
  await reset();
}

// ── 2. Every way this scan can say no carries a location and never the term.
//
// The arms are raised off different evidence by different reads, so each is driven
// separately: a denylisted ADDED line, a denylisted commit MESSAGE (a different git read
// entirely), and a chunk read that died. All three return text the transcript keeps.
{
  const arms: Array<[string, () => Promise<void>, boolean]> = [
    [
      "a denylisted added line",
      async () => {
        await commitOne("pkg/a.txt", `token = ${HOST}\n`, "chore: a token added");
      },
      false,
    ],
    [
      "a denylisted commit message",
      async () => {
        await commitOne("pkg/b.txt", "a public line\n", `chore: ship the ${HOST} today`);
      },
      false,
    ],
    [
      "an unreadable chunk read",
      async () => {
        await commitOne("pkg/c.txt", "a public line\n", "chore: a clean commit");
      },
      true,
    ],
  ];

  for (const [label, seed, breakRead] of arms) {
    await reset();
    await seed();
    const exec = breakRead
      ? async (cmd: string, opts: { argv?: string[]; cwd?: string }) => {
          if (isPatchRead(opts.argv ?? [])) {
            return Promise.reject(
              Object.assign(new Error("stdout maxBuffer length exceeded"), {
                code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
              }),
            ) as never;
          }
          return passThrough(cmd, opts) as never;
        }
      : passThrough;
    const verdict = await inspectWith(pushCommand(), exec);
    assert(verdict !== undefined, `${label}: the push is refused`);
    const whole = `${verdict?.reason ?? ""} ${verdict?.verdict.location ?? ""}`;
    assert(!whole.includes(HOST), `${label}: the refusal quotes no term (${whole.slice(0, 180)})`);
    assert(
      (verdict?.reason ?? "").length > 0 || (verdict?.verdict.location ?? "").length > 0,
      `${label}: the refusal says something an operator can act on`,
    );
  }
  await reset();
  // Control for the message arm: the same message with the term removed is allowed, so
  // the row above refused on the term and not on the shape of the command.
  await commitOne("pkg/b2.txt", "a public line\n", "chore: ship the thing today");
  assert(
    (await inspectWith(pushCommand(), passThrough)) === undefined,
    "control: the same command without the term is allowed",
  );
  await reset();
}

// ── 3. An unreadable denylist is a refusal, never a scan of nothing.
//
// A guard that treated an unreadable list as "no entries" would let every private term in
// the range out while reporting a clean scan. The row hands the guard the SAME typed
// answer its reader returns when the file will not open.
{
  await reset();
  await commitOne("pkg/d.txt", `host = ${HOST}\n`, "chore: the term again");
  const readable = await inspectWith(pushCommand(), passThrough);
  assert(readable !== undefined, "with a readable list the term is refused");
  // The refusal must be ACTIONABLE without naming the term: an entry LINE to look up and
  // the list's PATH to look in. Which path is the renderer's decision (it names wherever
  // its own reader consults, which under a test harness is an isolated HOME), so the row
  // pins the SHAPE of what it prints rather than a literal a future default could move.
  const reason = readable?.reason ?? "";
  assert(
    /denylist line \d+/.test(reason),
    `the refusal names the entry line that matched (${reason.split("\n")[1]?.slice(0, 130)})`,
  );
  const named = /([/][\w./~@-]+denylist)/.exec(reason)?.[1] ?? "";
  assert(
    named !== "" && named.includes("pi-rukas"),
    `and names the list's path, where the operator edits it (${JSON.stringify(named)})`,
  );
  assert(SCRATCH_LIST !== "", "and the rig installed its own scratch list");

  // The opposite state, which the same reader must NOT confuse with the one above: a list
  // that is simply absent is not a fault, and the built-in generic set still applies. A
  // reader that degraded "no list configured" to "unreadable" would refuse EVERY publish
  // in the repo, and a control that only ever tests a readable list cannot see that.
  await reset();
  await commitOne("pkg/h.txt", "an ordinary public line\n", "chore: an ordinary commit");
  const absentList = await inspectWithList(
    pushCommand(),
    passThrough,
    `${unreadableListPath}-does-not-exist`,
  );
  assert(
    absentList === undefined,
    `a configured-but-absent list is not a fault, and a clean publish stays allowed (${String(absentList?.reason).split("\n")[1]?.slice(0, 130)})`,
  );

  // The list is configured but the reader genuinely cannot read it (a directory where the
  // file should be), so the state arrives through the reader and the guard's OWN
  // classification is what the row tests. A pre-fabricated unreadable value would walk
  // past the very branch this row exists to pin, and a guard that degraded an unreadable
  // list to "no entries" would let the term through while reporting a checked publish.
  const unreadable = await inspectWithList(pushCommand(), passThrough, unreadableListPath);
  assert(unreadable !== undefined, "an unreadable denylist is a refusal, never a clean scan");
  assert(
    unreadable?.verdict.kind === "unreadable",
    `and the verdict says the check did not run (${String(unreadable?.verdict.kind)}: ${String(unreadable?.reason).split("\n")[1]?.slice(0, 120)})`,
  );
  assert(!(unreadable?.reason ?? "").includes(HOST), "and the unreadable refusal quotes no term");
  assert(
    (unreadable?.reason ?? "").includes("not a regular file") ||
      /could not be read/.test(unreadable?.reason ?? ""),
    "and it says why, in the reader's own words",
  );
  await reset();
}

// ── 4. The registered guard and the range scan agree on the same command.
//
// The rows above call the guard; this one calls it with the chunk recorder attached and
// asserts the guard's ANSWER is the verdict the chunked scan produced — the right number
// of per-commit reads, the right file, and a control that allows the same shape with the
// term removed. A guard that refused on a range the scan judged clean (or the reverse) is
// a guard whose suite says one thing and whose hook does another.
{
  await reset();
  await commitOne("pkg/e.txt", "a public line\n", "chore: a clean commit");
  await commitOne("pkg/f.txt", `secret = ${HOST}\n`, "chore: a dirty commit");
  const chunks = recorder(isPatchRead);
  const guard = await inspectWith(pushCommand(), chunks.exec);
  assert(guard !== undefined, "the guard refuses the push");
  assert(
    chunks.argv.length === 2,
    `the guard's own scan read both commits, one chunk each (${String(chunks.argv.length)})`,
  );
  assert(
    guard?.verdict.kind === "denylist" && (guard?.verdict.location ?? "").includes("pkg/f.txt"),
    `and refused on the added line, naming the file (${String(guard?.verdict.location)})`,
  );

  await reset();
  await commitOne("pkg/g.txt", "a public line\n", "chore: only clean commits");
  const clean = await inspectWith(pushCommand(), passThrough);
  assert(clean === undefined, "control: the same guard allows the range with the term removed");
  await reset();
}

cleanup();
process.exit(exit);
