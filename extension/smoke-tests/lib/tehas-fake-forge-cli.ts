#!/usr/bin/env bun
/**
 * lib/tehas-fake-forge-cli — one offline `tehas-forge`, run by the REAL tehas
 * adapter off PATH.
 *
 * `tehas-fake-forge.ts` installs a shim of that name in a tmp bin dir which
 * execs bun on this file, so the production transport (`execp`'s argv form)
 * is what delivers argv here — the test proves the tokens the CLI receives
 * are the tokens the adapter built, never a shell-joined string. Every call
 * appends its received argv (plus the bytes behind `--body-file`, when one
 * was passed, so a write conformance case can name what the CLI actually
 * carried) to a JSONL log. One recorded row answers with the bytes and code
 * it names — stdout, an optional stderr line, and the exit code — so a row
 * can be envelope-less, carrying only a stderr line and a summary exit: the
 * exit codes the native face answers on by their code alone are replayed
 * through the real transport, never flattened to success. A call no row
 * answers exits 9 with one stderr line: a new production call is seen, never
 * silently swallowed.
 */
import { appendFileSync, readFileSync } from "node:fs";

const replayFile = process.env.TEHAS_REPLAY as string;
const callsFile = process.env.TEHAS_CALLS as string;
const argv = process.argv.slice(2);

/** One call's log entry: the argv as received, and the body file's bytes if any. */
const entry: Record<string, unknown> = { argv };
const bodyAt = argv.indexOf("--body-file");
if (bodyAt !== -1) {
  const file = argv[bodyAt + 1];
  entry.bodyFile = typeof file === "string" ? readFileSync(file, "utf8") : undefined;
}
appendFileSync(callsFile, `${JSON.stringify(entry)}\n`);

interface Row {
  key: string;
  flags?: string[];
  stdout: string;
  stderr?: string;
  exit?: number;
}

const rows = JSON.parse(readFileSync(replayFile, "utf8")) as Row[];
// A row's key is the call's leading words — "<noun> <verb>" and optionally
// the identifying positional (the record number). The most specific row
// wins: longest key first, then flags — flags are how a test separates
// `--mine` from the full thread without making the broad row unreachable.
const matches = (r: Row): boolean =>
  r.key.split(" ").every((word, i) => argv[i] === word) &&
  (r.flags ?? []).every((f) => argv.includes(f));
const candidates = rows.filter(matches);
if (candidates.length === 0) {
  console.error(`tehas-forge-replay: no recorded row for ${argv.join(" ")}`);
  process.exit(9);
}
candidates.sort(
  (a, b) =>
    b.key.split(" ").length - a.key.split(" ").length ||
    (b.flags?.length ?? 0) - (a.flags?.length ?? 0),
);
const row = candidates[0] as Row;
if (row.stderr !== undefined) process.stderr.write(row.stderr);
process.stdout.write(row.stdout);
process.exit(row.exit ?? 0);
