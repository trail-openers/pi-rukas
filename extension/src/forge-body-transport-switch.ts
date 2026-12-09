/**
 * forge-body-transport-switch — the ONE reader of the switch that restores the
 * pre-#2936 forge write path, where a body was posted without either of the
 * transport's two guarantees.
 *
 * `forge-body-transport.ts` states two rules: a body whose whole text is an
 * `@`-prefixed path token is refused before a command is built, and after a write
 * the stored text is read back and compared with what was sent. A gate that is
 * never observed red proves nothing (AGENTS.md §6), and both rules sit on the
 * normal path of every forge write, so the way to observe them failing is to
 * remove them and watch the rows that depend on them fail with it. That is what
 * `"0"` does, byte for byte the way `gl-issue-create-switch.ts` does the same job
 * for the GitLab create: it returns the unguarded path and nothing else changes.
 *
 * Only the literal `"0"` turns the guarantees off; unset and any other value leave
 * them on. Read at CALL time, not at module load: the smoke tests pin both arms in
 * one bun process, and a load-time read would report the first value for both and
 * let the suite agree with itself.
 */

/** Whether the forge write path enforces the path-token refusal and the read-back. */
export function forgeBodyTransportGuardsEnabled(): boolean {
  return process.env.PI_ENSEMBLE_FORGE_BODY_TRANSPORT !== "0";
}
