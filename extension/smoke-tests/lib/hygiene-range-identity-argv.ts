/**
 * hygiene-range-identity-argv.ts — how a test recognises the identity module's three reads
 * (#2763).
 *
 * The push scan's identity step asks git three bounded questions: resolve the destination's
 * tip, name the paths whose content differs from it, and count added lines per path. A test
 * row that wants to say WHICH of them broke — or that a scan made exactly one of them, or
 * made each in the right form — needs to tell the argvs apart, and the subcommand alone does
 * not: `rev-parse --verify --quiet` is also how the scan resolves each refspec source and
 * HEAD, and `git diff` is the shape of plenty of other reads. Each predicate below therefore
 * keys on the argument that makes the read the identity module's own, not merely a read of
 * the same subcommand, and the comment on each names the collision it rules out.
 */

/**
 * The identity module's resolve of the DESTINATION's tip.
 *
 * The collision this rules out is the scan's own source and HEAD resolves, which share
 * `rev-parse --verify --quiet`. The destination resolve is the only one whose operand is a
 * remote-tracking ref, and the peeled `^{commit}` is the identity module's own asking, so the
 * pair pins it: a row that counted on the subcommand alone would report the tip was resolved
 * twice on a scan that resolved it exactly once.
 */
export const isTipRead = (argv: readonly string[]): boolean =>
  argv[0] === "rev-parse" &&
  argv[1] === "--verify" &&
  argv[2] === "--quiet" &&
  String(argv[3] ?? "").startsWith("refs/remotes/") &&
  String(argv[3] ?? "").endsWith("^{commit}");

/**
 * The tree read that names the paths differing from the destination's.
 *
 * Keyed on `--name-only` as well as the subcommand: `git diff` is every other diff the guard
 * family asks, and only this one asks for names rather than content or counts.
 */
export const isNameOnlyRead = (argv: readonly string[]): boolean =>
  argv[0] === "diff" && argv.includes("--name-only");

/**
 * The tree read that counts added and deleted lines per path.
 *
 * Keyed on `--numstat` for the same reason, and kept distinct from
 * {@link isNameOnlyRead}: the two reads differ by one flag and a row about a broken count
 * read must not be satisfied by the name read.
 */
export const isNumstatRead = (argv: readonly string[]): boolean =>
  argv[0] === "diff" && argv.includes("--numstat");

/**
 * The shapes a row uses to make one identity read FAIL, and the selector that says which.
 *
 * A rejection has to look like the real thing: node's execFile failure carries `code`,
 * `killed`, `signal` and the git stderr, and the identity module reads those to tell an
 * absent repository from a broken read from a wall-clock kill. A plain `new Error()` would
 * let a row pass that production would classify differently.
 */

/** Which identity read a sabotaged row means. */
export type IdentityReadKind = "tip" | "nameOnly" | "numstat";

/** The predicate for one identity read's argv. */
export function isIdentityRead(kind: IdentityReadKind): (argv: readonly string[]) => boolean {
  return kind === "tip" ? isTipRead : kind === "nameOnly" ? isNameOnlyRead : isNumstatRead;
}

/** A rejected read shaped like node's execFile failure for a git that exited `code`. */
export const gitFailure = (stderr: string, code: number | string = 128) =>
  Object.assign(new Error(`Command failed: git${String.fromCharCode(10)}${stderr}`), {
    code,
    killed: false,
    signal: null,
    stdout: "",
    stderr,
  });

/** A rejected read shaped like a wall-clock kill of the read. */
export const killedRead = () =>
  Object.assign(new Error("Command failed: git"), {
    code: null,
    killed: true,
    signal: "SIGTERM",
    stdout: "",
    stderr: "",
  });

/**
 * The shapes a row uses to make one identity read FAIL, and the selector that says which.
 *
 * A rejection has to look like the real thing: node's execFile failure carries `code`,
 * `killed`, `signal` and the git stderr, and the identity module reads those to tell an
 * absent repository from a broken read from a wall-clock kill. A plain `new Error()` would
 * let a row pass that production would classify differently.
 */

/** Which identity read a sabotaged row means. */
export type IdentityReadKind = "tip" | "nameOnly" | "numstat";

/** The predicate for one identity read's argv. */
export function isIdentityRead(kind: IdentityReadKind): (argv: readonly string[]) => boolean {
  return kind === "tip" ? isTipRead : kind === "nameOnly" ? isNameOnlyRead : isNumstatRead;
}
/**
 * An executor that rejects every identity read of kind `kind`, and answers the rest through
 * `forward` — which the caller takes from the rig, so the reads it does not intercept still
 * run in the directory the SCAN named rather than the rig's clone.
 */
export function sabotageReads(
  kind: IdentityReadKind,
  rejection: unknown,
  forward: (cmd: string, opts?: { argv?: string[]; cwd?: string }) => Promise<unknown>,
): (cmd: string, opts?: { argv?: string[]; cwd?: string }) => Promise<unknown> {
  const which = isIdentityRead(kind);
  return (cmd, opts) =>
    which(opts?.argv ?? []) ? Promise.reject(rejection) : forward(cmd, opts);
}
