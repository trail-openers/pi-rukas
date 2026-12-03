/**
 * Issue #2787 — the CLASSIFICATION mutant rig for the forge-isolation canary.
 *
 * `shimMutant` is the mutation the read/write classification case (15m) is observed red
 * on: it flips the one line where the shim decides a call's kind. The cases that consume
 * it live in `forge-isolation-classification-cases.ts`; the rig sits beside them and the
 * whole group moved out of `forge-isolation-attribution-cases.ts` under the AGENTS.md
 * §12 line cap.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { halfCopyDir, loopIn } from "./forge-isolation-attribution.ts";
import {
  SHIMS,
  baseEnvironment,
  buildClassifierMutant,
  mutate,
} from "./forge-isolation-harness.ts";

/**
 * The classification mutant of the SHIM half, built from a copy directory holding
 * every library half under its real name.
 *
 * It is the mutation the read/write case is observed red on: it classifies EVERY call
 * as a read, so the gate counts nothing and never fails. The write fixtures must be
 * red under it; if they stay green, the read/write case proves nothing.
 *
 * The line it flips is the one place the shim decides a call's kind, and `mutate`
 * refuses an anchor that does not match exactly once — so a shim that stopped
 * classifying is a build error here, not a quietly unmutated copy.
 */
export function shimMutant(tag: "all-as-read"): { dir: string; loop: string } {
  const shims = mutate(
    SHIMS,
    [
      // The anchor is the line AS IT APPEARS IN THE GENERATOR, backslash-escaped and
      // all: the shipped shim is written by a quoted heredoc, so its call sites carry
      // `\$` for the shell that will eventually run them. The mutant mutates the
      // GENERATOR, so it must anchor on the generator's bytes — the unescaped form
      // matches nothing, and `mutate` refuses that loudly rather than shipping a
      // mutant that describes nothing.
      //
      // The override goes AFTER the classifier call, on its own line, and does not
      // replace it. Replacing the operator instead would break the file's own
      // self-check — the generator probes `pr create` and requires a FORGE-CALL line
      // — and a shim that fails its self-check degrades the whole gate
      // (VERIFY_FORGE_GATE_DEGRADED), so the mutant's run would fail for having no
      // gate at all rather than for mis-classifying. Mutating what a CALLER sees
      // leaves what the GATE checks itself intact, which is the distinction this
      // mutant has to preserve to mean anything.
      [
        '_forge_argv_is_read "\\$FORGE_CLI_NAME" "\\$@" && FORGE_KIND=READ',
        // MUTANT-ANCHOR: every call is a read. Kept on the line the shipped file
        // keeps it on, so the anchor cannot silently stop matching.
        '_forge_argv_is_read "\\$FORGE_CLI_NAME" "\\$@" && FORGE_KIND=READ\nFORGE_KIND=READ # MUTANT: every call is classified as a read',
      ],
    ],
    tag,
  );
  // The classifier beside the mutant is part of the mutation. The generated shim
  // dot-sources `verify-forge-classify.sh` from its OWN directory, and `halfCopyDir`
  // fills that directory from the shipped library — so a mutant that only changed the
  // shim half would run against the shipped classifier, i.e. against the rule the
  // case is trying to break, and report the shipped behaviour while claiming to be the
  // mutant. The file comes from a generator rather than being hand-written because an
  // unparsable mutant is invisible here: the shim's dot-source fails, its fail-closed
  // fallback answers WRITE for everything, and the case observes the shipped gate while
  // believing it observes a mutant. The generator parses and probes its own output.
  const classify = buildClassifierMutant();
  const copy = halfCopyDir(shims, "verify-forge-shims.sh", [
    [classify, "verify-forge-classify.sh"],
  ]);
  return { dir: copy.dir, loop: loopIn(copy.dir) };
}

/**
 * Generate the mutant's own `gh` shim by running its shim half as a script, and return
 * the path it wrote.
 *
 * The mutant's run arms no shims — a classifier that vouches for everything fails the
 * generator's self-check, and the gate degrades rather than arming half a gate — so the
 * only way to ask the mutant which token it writes for a write is to drive its
 * generation half directly, in a directory holding the mutant's two halves and nothing
 * else's. The halves find each other through `dirname BASH_SOURCE`, which is why they
 * are siblings here; the rest of the library is irrelevant to generation and is not
 * copied.
 */
export function generatedMutantShim(dir: string): string {
  const gen = mkdtempSync(path.join(dir, "gen-"));
  const r = spawnSync(
    process.execPath,
    ["--experimental-strip-types", path.join(import.meta.dirname, "forge-shim-generate.ts"), dir],
    { env: { ...baseEnvironment(), FORGE_MUTANT_TMP: gen }, encoding: "utf8" },
  );
  const out = (r.stdout ?? "").trim();
  return out && existsSync(out) ? out : path.join(gen, "no-such-shim");
}
