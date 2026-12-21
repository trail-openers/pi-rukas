/**
 * merge-grammars — what the merge guard's grammar knows about each forge
 * CLI's one merge command: the tool word, the noun, and the flags the parser
 * in `merge-allowlist.ts` validates against.
 *
 * Split from `merge-allowlist.ts` along the seam its other modules already
 * use (`merge-refusals.ts` holds its prose, `merge-lex-views.ts` its trigger
 * patterns): the tables are data about the CLIs, the classifier keeps the
 * decision, and the size cap (AGENTS.md §12) falls on the seam rather than on
 * a comment budget. A new forge backend joins as one table here plus one
 * `words[0]` branch in the classifier's `classify` — nothing in the decision
 * path changes.
 */

/**
 * What the guard's grammar knows about one forge CLI's merge command.
 */
export interface ForgeGrammar {
  forge: "github" | "gitlab";
  tool: string;
  noun: string;
  /** Exact `/`-separated segment count of a repo value; undefined = any (≥ 2). */
  repoSegments?: number;
  /** Flags that take no value. A `--long=value` entry is matched whole. */
  bool: ReadonlySet<string>;
  /** Flags whose value is the next word, or `--long=value`. */
  valued: ReadonlySet<string>;
  /** Whether `--repo=VALUE` is accepted. */
  repoEq: boolean;
  /**
   * A repo-selector flag this CLI takes in addition to `-R`/`--repo`, in its
   * spaced valued form only: its value is recorded as the merge's repo, so
   * the guard's target read executes against the named project (tehas-forge:
   * `--project OWNER/REPO`). A glued `--flag=` form is not a selector — the
   * CLI's own spelling is spaced, and the grammar refuses the glued form.
   */
  projectFlag?: string;
  /** A flag every merge must carry (the deferred-merge opt-out, glab). */
  requiredFlag?: string;
}

// Deferred merges (gh `--auto`, glab `--when-pipeline-succeeds`/`--auto-merge`)
// run later, against whatever head the PR has by then, so the guard's one-time
// ledger and head check would not cover them. Recent glab queues one by
// default, so a glab merge must carry `--auto-merge=false`.
export const GH: ForgeGrammar = {
  forge: "github",
  tool: "gh",
  noun: "pr",
  repoSegments: 2,
  bool: new Set([
    "--squash",
    "-s",
    "--merge",
    "-m",
    "--rebase",
    "-r",
    "--delete-branch",
    "-d",
    "--delete-branch=true",
    "--delete-branch=false",
    "--disable-auto",
  ]),
  valued: new Set([
    "--subject",
    "-t",
    "--body",
    "-b",
    "--body-file",
    "-F",
    "--match-head-commit",
    "--author-email",
    "-A",
  ]),
  repoEq: true,
};

export const GLAB: ForgeGrammar = {
  forge: "gitlab",
  tool: "glab",
  noun: "mr",
  bool: new Set([
    "--squash",
    "-s",
    "--remove-source-branch",
    "-d",
    "--rebase",
    "-r",
    "--yes",
    "-y",
    "--auto-merge=false",
  ]),
  valued: new Set(["--message", "-m", "--squash-message", "--sha"]),
  repoEq: false,
  requiredFlag: "--auto-merge=false",
};

// The tehas code-host backend merges with `tehas-forge change merge`. Its
// project is a github-style `owner/repo`, so a tehas merge classifies as
// `github` and shares the gh-side target reads (merge-target.ts): the guard
// executes its target read against the project the command SELECTS —
// `-R`/`--repo`, or the CLI's own `--project`, both recorded as the repo —
// so a command naming a foreign project fails closed at that read rather
// than being checked against the container's own PR. A foreign project is
// refused there by whoever answers the read (an unknown repo, or the tehas
// host's own project refusal); trusting that refusal is the host contract,
// not this table's claim. The CLI has no deferred-merge form to opt out of,
// so no requiredFlag, and it takes a repo only as a spaced `-R`/`--repo`/
// `--project` VALUE — never a glued `--repo=` or `--project=`.
export const TEHAS: ForgeGrammar = {
  forge: "github",
  tool: "tehas-forge",
  noun: "change",
  repoSegments: 2,
  bool: new Set(["--squash", "--merge", "--rebase", "--delete-branch", "--json"]),
  valued: new Set(["--subject", "--head-commit", "--how", "--forge"]),
  repoEq: false,
  projectFlag: "--project",
};
