#!/usr/bin/env bun
/**
 * #2837 decision (c), the host-contract half — what every document the lean
 * composition can terminate with owes the host, pinned ACROSS the arms rather
 * than per builder.
 *
 * docs/headless.md ("The two-tier composition") promises a `--json` host exactly
 * one document on every terminating path, and that the document tells the host
 * its own code. A builder that drops a field is invisible to a suite that reads
 * only the arm it cares about, and invisible to a supervisor that reads the code
 * out of the document to decide whether its child answered, so this table is the
 * assertion: for each arm, the document's exact top-level key set and its code.
 *
 * The arms are not interchangeable documents and the table says so:
 *
 *   - the ANSWERED run and the multi-issue REFUSAL are this ticket's builders
 *     (decision (d)): the classic key set, so a host reads one reader for both
 *     engines, `error` beside `issues` on the refusal alone;
 *   - the two plain refusals (an unknown flag, a bad `--timeout`) are the SHARED
 *     `badArguments` shape every subcommand answers with — `error` alone, no
 *     schema, no projected issue, and no second code, because the process code IS
 *     the refusal's code. `test-headless-work-lean-result.ts` pins that shape;
 *     its presence here says the lean verbs use it rather than inventing one;
 *   - the verb's own CRASH is #1924's hardened failure document, which this
 *     ticket must not change;
 *   - the wedge and supervisor-crash PROJECTIONS belong to `ensure-result.ts` and
 *     `supervise.ts`, keep their shape, and are read by their `error.code` (the
 *     supervisor's `parseResultLine` accepts either form).
 *
 * In-process through the same injected seams as
 * `test-headless-lean-supervision.ts` — no CLI is spawned.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXIT } from "../src/headless/exit-code.ts";
import { RESULT_SCHEMA_VERSION } from "../src/headless/result.ts";
import { driveLeanRun } from "./lib/lean-supervision-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string, extra?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${extra === undefined ? "" : ` (got ${JSON.stringify(extra)})`}`);
    exit = 1;
  }
}

const repoRoot = await mkdtemp(path.join(tmpdir(), "lean-supervision-docs-"));
const drive = (opts = {}) => driveLeanRun(repoRoot, opts);
const doc = (line: string | undefined): Record<string, unknown> =>
  JSON.parse(line ?? "{}") as Record<string, unknown>;

/** The keys a real build adds and every arm is compared without. */
const EXTRA = new Set(["resources"]);
const keys = (p: Record<string, unknown> | undefined): string[] | undefined =>
  p === undefined
    ? undefined
    : Object.keys(p)
        .filter((k) => !EXTRA.has(k))
        .sort();

const ANSWER = ["buildCommit", "buildVersion", "exitCode", "issues", "schemaVersion"];
const REFUSAL = ["buildCommit", "buildVersion", "error", "exitCode", "issues", "schemaVersion"];
const PLAIN = ["error"];
const CRASH = ["error", "exitCode", "issue", "subcommand"];
const WEDGE = ["error", "exitCode", "issues", "schemaVersion"];
const PROJECTION = ["buildCommit", "buildVersion", "error", "exitCode", "issues", "schemaVersion"];

/**
 * One row per terminating path: its name, the code its document owes, the key set
 * it owes, whether that document is the plain shared refusal (no code of its own),
 * and whether `schemaVersion` is this ticket's promise on it.
 */
interface Arm {
  label: string;
  code: number;
  keys: string[];
  plain?: boolean;
  schema?: boolean;
  /** `issues[0].driver`, when this arm's document is one an engine produced. */
  driver?: string;
  run: () => Promise<string | undefined>;
}

try {
  const arms: Arm[] = [
    {
      label: "the answered run",
      code: EXIT.merged,
      keys: ANSWER,
      schema: true,
      run: () => drive({ supervised: true }).then((d) => d.docs[0]),
      // Decision (d): the entry says WHICH engine ran. A host that reads one
      // reader for both engines switches on this word, and a projection that
      // stopped writing it would leave every lean run looking like the bridge.
      driver: "lean",
    },
    {
      label: "a run whose engine threw",
      code: EXIT.crash,
      keys: CRASH,
      run: () => drive({ throws: new Error("boom"), supervised: true }).then((d) => d.docs[0]),
    },
    {
      label: "a run that never settled",
      code: EXIT.crash,
      keys: WEDGE,
      schema: true,
      run: () =>
        drive({ neverSettles: true, wedgeMs: 25, supervised: true }).then((d) => d.docs[0]),
    },
    {
      label: "a child that died without printing",
      code: EXIT.crash,
      keys: PROJECTION,
      schema: true,
      run: () => drive({ childDies: true }).then((d) => d.docs[0]),
    },
    {
      label: "a multi-issue refusal",
      code: EXIT.refused,
      keys: REFUSAL,
      schema: true,
      run: () => drive({ argv: ["7", "8", "--json"], supervised: true }).then((d) => d.docs[0]),
    },
    {
      label: "an unknown flag",
      code: EXIT.refused,
      keys: PLAIN,
      plain: true,
      run: () =>
        drive({ argv: ["7", "--restart", "--json"], supervised: true }).then((d) => d.docs[0]),
    },
    {
      label: "a bad --timeout",
      code: EXIT.refused,
      keys: PLAIN,
      plain: true,
      run: () => drive({ argv: ["7", "--timeout", "0"], supervised: true }).then((d) => d.docs[0]),
    },
  ];

  for (const a of arms) {
    const p = doc(await a.run());
    assert(
      JSON.stringify(keys(p)) === JSON.stringify(a.keys),
      `${a.label}'s document is exactly ${JSON.stringify(a.keys)}`,
      keys(p),
    );
    // Every arm answers with a code a host can read from the DOCUMENT rather than
    // only from the process — except the plain shared refusal, whose document is
    // `error` alone and whose code is the process's 40.
    assert(
      a.plain === true ? p.exitCode === undefined : p.exitCode === a.code,
      a.plain === true
        ? `${a.label}'s document is the plain shared refusal (error alone; the process code is the answer)`
        : `${a.label}'s document carries its own exitCode ${a.code}`,
      { exitCode: p.exitCode, error: p.error },
    );
    assert(
      a.schema === true ? p.schemaVersion === RESULT_SCHEMA_VERSION : true,
      `${a.label}'s document ${a.schema === true ? `carries schemaVersion ${RESULT_SCHEMA_VERSION}` : "keeps its own tier's shape (read by error.code)"}`,
      p.schemaVersion,
    );
    if (a.driver !== undefined) {
      const entry = (p.issues as Record<string, unknown>[] | undefined)?.[0];
      assert(
        entry?.driver === a.driver,
        `${a.label}'s issues[0] names the engine that ran (driver "${a.driver}")`,
        entry?.driver,
      );
    }
  }
} finally {
  await rm(repoRoot, { recursive: true, force: true });
}

process.exit(exit);
