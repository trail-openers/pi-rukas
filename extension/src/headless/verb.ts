/**
 * headless/verb — what the plan, research, agents-md and lens-review
 * subcommands share (headless S6, #1021).
 *
 * Each subcommand prints exactly one JSON document on stdout (`--json` is
 * accepted and changes nothing) and writes NDJSON `log` lines on stderr
 * through its DriverHost. A subcommand returns a `VerbOutcome`; cli.ts prints
 * it and exits with its code. Bad arguments are refused with exit 40 and the
 * `bad-arguments` error `work` uses.
 */

import type { DriverHost } from "../work-driver-host.ts";
import { EXIT } from "./exit-code.ts";

export interface VerbOutcome {
  exitCode: number;
  /**
   * The document `runSubcommand` prints, spread over the build fields.
   *
   * `undefined` means the verb wrote its own document to stdout and this one is
   * not to be printed — the supervised compositions (`classic-run.ts`,
   * `lean-run.ts`, #2837) are the only such verbs: their guarantee owns the one
   * document.
   */
  doc?: Record<string, unknown>;
}

/**
 * What every subcommand runs with. `host` is the headless DriverHost.
 *
 * `print` is the channel to the HOST's stdout, for the verbs that own their own
 * document (the supervised work compositions, #2837): they write it there rather
 * than through `process.stdout`, so the one-document latch keeps counting. A
 * context with no channel — a test that calls a verb directly — leaves the
 * document on the outcome for the caller to read, which is the shape the verb's
 * own suite drives. It must not be shared between two runs that both print: the
 * one-document property is the latch's, and a latch is per process by design.
 */
export interface VerbContext {
  repoRoot: string;
  host: DriverHost;
  print?: (doc: Record<string, unknown> | undefined) => void;
}

/** The refusal for argv a subcommand cannot run. */
export function badArguments(message: string): VerbOutcome {
  return { exitCode: EXIT.refused, doc: { error: { code: "bad-arguments", message } } };
}

/**
 * Hand a verb's ONE document to its owner and report the code (#2837).
 *
 * The supervised verbs own their document — the answered one and the
 * crash/refusal ones — so `doc` is left out of the outcome (`runSubcommand`
 * prints nothing for such a verb) and the bytes go out once, through
 * `ctx.print` — the latch-backed writer, never `process.stdout`, which is how a
 * second document on the host's stream starts. A context with no channel is a
 * caller that reads the outcome itself, and gets the document back on it.
 */
export function emitVerbDoc(ctx: VerbContext, out: VerbOutcome): VerbOutcome {
  if (out.doc === undefined || ctx.print === undefined) return out;
  const doc = out.doc;
  ctx.print(doc);
  return { exitCode: out.exitCode };
}

export interface FlagSpec {
  /** Flags that take no value. */
  bool: readonly string[];
  /** Flags that take one value (the next argv entry). */
  value: readonly string[];
}

export interface ParsedFlags {
  bool: Set<string>;
  value: Map<string, string>;
  positional: string[];
}

/** Parse argv against `spec`. An unknown flag or a flag missing its value is an error. */
export function parseFlags(
  argv: readonly string[],
  spec: FlagSpec,
): ParsedFlags | { error: string } {
  const out: ParsedFlags = { bool: new Set(), value: new Map(), positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i] as string;
    if (!tok.startsWith("--")) out.positional.push(tok);
    // A VALUE flag is tested before a bool one: a name may legitimately appear in
    // both lists (`work-lean` publishes `--timeout` in its flag list AND takes a
    // value), and a parser that checked bools first would consume the flag, leave
    // its minutes as a positional, and then fail the positional count.
    else if (spec.value.includes(tok)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) return { error: `${tok} needs a value` };
      out.value.set(tok, v);
    } else if (spec.bool.includes(tok)) out.bool.add(tok);
    else return { error: `unknown argument "${tok}"` };
  }
  return out;
}
