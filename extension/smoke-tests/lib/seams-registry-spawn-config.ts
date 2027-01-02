/**
 * seams-registry-spawn-config — the #2019 operator-config entry of the seam
 * table `test-seams-wired.ts` enforces.
 *
 * Split out of `seams-registry.ts` for the 500-line gate (AGENTS.md §12), the
 * same way the merge-ledger and #1454 groups were: `seams-registry.ts` spreads
 * this back into `SEAMS`, so `test-seams-wired.ts` sees one identical table
 * whichever file an entry was added to.
 */

import type { Seam } from "./seams-registry.ts";

export const SEAMS_SPAWN_CONFIG: Seam[] = [
  {
    // #2019 — the operator-config guard: snapshot / verify / restore around a
    // child's lifetime for the files that carry the operator's git identity
    // and forge credentials. `withOperatorConfigGuard` is called by spawn and
    // the three continuation/re-ask paths; `protectedPaths` is exported
    // only so a test can point the guard at a sentinel home — the real home must
    // never be the fixture, since writing it IS the bug this module fixes.
    file: "spawn-operator-config.ts",
    pending: {},
    testOnly: {
      protectedPaths:
        "the path resolver, read from the env it is handed; the guard suite drives it against a mkdtemp sentinel home",
      __openInPlaceForTest:
        "the in-place open, so the entry-hardening case can put a symlink at the target at the moment of the open (a swap raced against the guard would prove nothing); lib/opcfg-entry-cases.ts drives it, and restoreOne is its only production caller",
    },
    canary: { symbol: "withOperatorConfigGuard", importer: "spawn.ts" },
  },
  {
    // Redacted leaf-key classification appended to the restore disclosure. The
    // scanner and its caps live here so spawn-operator-config.ts stays below
    // the source-size ceiling; restoration never depends on a successful scan.
    file: "opcfg-keyrecord.ts",
    pending: {},
    testOnly: {
      OPCFG_KEY_RECORD_MAX_BYTES: "the per-side byte ceiling, driven by test-opcfg-keyrecord.ts",
      OPCFG_KEY_RECORD_MAX_ENTRIES: "the per-side leaf-entry ceiling, driven by test-opcfg-keyrecord.ts",
      OPCFG_KEY_PATH_MAX_UNITS: "the per-path UTF-16 cut, driven by test-opcfg-keyrecord.ts",
      OPCFG_KEY_CLAUSE_MAX_UNITS: "the whole-clause UTF-16 ceiling, driven by test-opcfg-keyrecord.ts",
      OPCFG_KEY_PATH_LIMIT: "the maximum named paths, driven by test-opcfg-keyrecord.ts",
    },
    canary: { symbol: "keySetClause", importer: "spawn-operator-config.ts" },
  },
  {
    // The adversarial verdict re-ask, loop side: it turns an unreadable round
    // into a recovered verdict or leaves the round exactly as it was. Both of
    // its production callers are `adversarial.ts` — the gated ask, and the
    // switch its reviewer brief reads.
    file: "adversarial-verdict-reask.ts",
    pending: {},
    testOnly: {
      // The ask itself, driven through the gate below by the loop-side suite (and
      // directly, with the real child, by the spawn suite). Kept separate from
      // `reaskRoundOnce` because the gate is the production entry and this is the
      // seam a test scripts the answer at.
      reaskRoundVerdict:
        "the one ask: calls the seam, reads its answer with the strict reader, folds only the child's cost; test-adversarial-verdict-reask.ts drives it",
    },
    canary: { symbol: "reaskRoundOnce", importer: "adversarial.ts" },
  },
  {
    // The re-ask's child plumbing: argv, env, stdin, bound, RPC stream. Only
    // the loop-side module spawns it, which is what keeps a second reviewer
    // child from appearing anywhere else in the harness.
    file: "adversarial-verdict-reask-child.ts",
    pending: {},
    testOnly: {
      // The child's argv and the RPC reply extraction: the shapes a real `pi`
      // child is judged by, asserted without spawning one (a live spawn is
      // refused offline by `assertLiveSpawnAllowed`).
      reaskChildArgs:
        "the re-ask child's argv; test-adversarial-verdict-reask-child.ts pins the resume flags and the no-fence ask",
      reaskReplyText:
        "the RPC-stream reply extractor; test-adversarial-verdict-reask-child.ts pins that only the last turn answers",
      // The temp-file write behind the child's `--append-system-prompt`; split
      // out of `writeReviewerPromptFile` so the mode and name are assertable
      // without a role's prompt file on disk. Returns the temp DIR with the file so
      // the spawner can remove the tree once the child settles.
      writeReaskPromptFile:
        "the prompt-file write (0700 dir, 0600 file, role-named, dir returned for cleanup); test-adversarial-verdict-reask-child.ts drives it against a mkdtemp root",
    },
    canary: { symbol: "spawnVerdictReaskChild", importer: "adversarial-verdict-reask.ts" },
  },
  {
    // The re-ask's shared vocabulary — tag, label, prompt, result clause, bound.
    // Read by the loop side AND the child side, so it sits below both: neither
    // half imports the other across the seam.
    file: "adversarial-verdict-reask-constants.ts",
    pending: {},
    canary: { symbol: "VERDICT_REASK_PROMPT", importer: "adversarial-verdict-reask.ts" },
  },
  {
    // The one-shot rpc child protocol: one prompt, stdin held open, and the close
    // done by the first `agent_end`. Its three callers are the one-shot children
    // (the verdict re-ask, the explore re-ask, the developer session continuation),
    // which is the whole point of extracting it — a stdin rule each of them used to
    // get wrong in the same way.
    file: "rpc-oneshot-child.ts",
    pending: {},
    testOnly: {
      // The line rule the pump closes on, driven directly so the decision has one
      // test rather than three near-copies of it.
      isFinalAgentEndLine:
        "the agent_end / willRetry line rule; test-rpc-oneshot-child.ts (1) pins that only a final agent_end answers and (1)'s willRetry arm pins the retry that must not be cut off",
      // The pump, separated from the run so a case can hand it PassThrough streams
      // and assert the close without a process.
      attachAgentEndStdinClose:
        "the stdout pump and its single close; test-rpc-oneshot-child.ts (1)-(2) and (6) pin the line rule, the non-answer, and the past-cap drain with its retained tail, while (8) pins that an agent_end past the cap still closes stdin (in its own chunk, and split across two), that a willRetry stamp past the cap does not, and that below the cap the stream is kept whole while the past-cap kept bytes stay bounded by the tail limit (whole-chunk eviction)",
      // The cap itself, named by no caller outside the module: an unbounded stdout
      // accumulator is the parent's OOM, which is why it is asserted to exist.
      ONE_SHOT_MAX_STDOUT_BYTES:
        "the bound below which the pump keeps the whole stream and past which it keeps only a bounded tail; test-rpc-oneshot-child.ts (6) and (8) pin that stdoutSize() counts every byte the child wrote past it, and that a stream below it reaches the reader byte-identical",
      // How much of a past-cap stream the pump retains. Named by no caller outside the
      // module either, and it is the bound that keeps the tail from growing with the
      // child, so it is asserted rather than assumed.
      ONE_SHOT_STDOUT_TAIL_BYTES:
        "the newest-bytes bound the pump retains PAST the cap (below it the stream is kept whole), whole-chunk evicted and never dropping the newest read; test-rpc-oneshot-child.ts (6) and (8) pin the kept bytes stay bounded by it — whole-chunk eviction holds the bound in whole chunks — end at the last byte written, and drop the oldest chunk",
    },
    canary: { symbol: "runOneShotChild", importer: "refusal-loop-one-shot.ts" },
  },
];
