/**
 * work-title — the rules a /work PR title, its commit subject and a /plan issue
 * title share.
 *
 * A title is a complete phrase written by the model that understood the change
 * (explore's `### Title`, the /plan caller's `title`). /work PR and commit
 * titles keep that complete source text; /plan instead derives a bounded first
 * sentence or clause. The driver checks a caller title or an unbounded
 * descriptor and asks once more when it does not fit. GitHub allows 256 characters,
 * so a long whole /work title is always valid.
 *
 * The `type(scope):` prefix is the target repository's convention, not the
 * driver's: it is added only when the repo's own recent history uses it, or
 * `PI_ENSEMBLE_CONVENTIONAL_COMMITS` says so.
 */

/** The longest title a model is asked to write, prefix included. */
export const TITLE_BUDGET = 72;

/** How many recent subjects the convention check reads. */
const HISTORY_DEPTH = 20;

const CONVENTIONAL_SUBJECT_RE = /^[a-z]+(\([^)]*\))?!?: \S/;

/** A title the driver uses as given: one non-empty line, within `budget`, not trailing off. */
export function fitsTitle(t: string | undefined, budget = TITLE_BUDGET): t is string {
  if (t === undefined) return false;
  const s = t.trim();
  return s !== "" && !s.includes("\n") && s.length <= budget && !/(?:…|\.\.\.)$/.test(s);
}

/**
 * Does the target repository write conventional-commit subjects?
 *
 * `PI_ENSEMBLE_CONVENTIONAL_COMMITS=1|0` decides outright. Otherwise the last
 * {@link HISTORY_DEPTH} non-merge subjects at `ref` (the cycle's base commit)
 * decide by majority. A history that cannot be read keeps the prefix, which is
 * what the driver wrote before it read history at all. `useArgv` selects the
 * executor's argv form for callers that do not accept a shell command string.
 */
export async function usesConventionalCommits(
  repoRoot: string,
  ref: string | undefined,
  execFn: (
    cmd: string,
    o?: { cwd?: string; maxBuffer?: number; argv?: string[] },
  ) => Promise<{ stdout: string }>,
  useArgv = false,
): Promise<boolean> {
  const forced = process.env.PI_ENSEMBLE_CONVENTIONAL_COMMITS;
  if (forced === "1") return true;
  if (forced === "0") return false;
  const at = ref !== undefined && /^[0-9a-f]{7,40}$/.test(ref) ? ref : "HEAD";
  let subjects: string[];
  try {
    const { stdout } = useArgv
      ? await execFn("git", {
          cwd: repoRoot,
          maxBuffer: 256 * 1024,
          argv: ["log", "-n", String(HISTORY_DEPTH), "--no-merges", "--format=%s", at],
        })
      : await execFn(`git log -n ${HISTORY_DEPTH} --no-merges --format=%s ${at}`, {
          cwd: repoRoot,
          maxBuffer: 256 * 1024,
        });
    subjects = stdout.split("\n").filter((s) => s.trim() !== "");
  } catch {
    return true;
  }
  if (subjects.length === 0) return true;
  const conventional = subjects.filter((s) => CONVENTIONAL_SUBJECT_RE.test(s)).length;
  return conventional * 2 > subjects.length;
}
