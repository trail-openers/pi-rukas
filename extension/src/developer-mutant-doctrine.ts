/** Shared wording for the checkpoint and single-file restore rules given to developers. */

export const COMMIT_BEFORE_MUTANT_RULE =
  "Commit your work before running any mutant check and after each concern.";

/** Lean children checkpoint on the run's own branch; the driver folds those commits later. */
export const LEAN_CHECKPOINT_RULE =
  'Before every mutant check or risky restore, stage all work with `git add -A` and make a checkpoint with `git commit -m "wip: checkpoint"` on the run\'s own lean branch; never push checkpoint commits.';

/** A mutant restore names one file and never gives git a tree, directory, or path list. */
export const MUTANT_RESTORE_RULE =
  "To restore a mutated file, re-read its committed bytes with `git show <commit>:<path>` and re-apply them to that one file with the edit tool; never use a command that touches the whole tree or other files. Forbidden restore commands include `git checkout <file>`, `git checkout .`, `git checkout -- .`, `git checkout <ref> -- .`, `git checkout <ref> -- <directory>`, `git checkout <ref> -- <file> <other-file>`, `git restore <path>`, `git restore --source=<ref> -- .`, `git restore --source=<ref> -- <directory>`, `git restore --source=<ref> -- <file> <other-file>`, `git restore --staged`, `git restore --staged <file> <other-file>`, `git reset --hard`, `git reset --merge`, `git reset --keep`, `git reset --mixed`, bare `git reset`, bare `git stash`, `git stash push`, `git stash save`, `git stash -u`, `git clean -f`, `git clean -fd`, and `git clean --force`. Repository and index redirects through Git environment variables or Git config options are also forbidden.";
