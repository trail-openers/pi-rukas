/** Git global-option and checkout/clean flag parsing for scoped restores. */

export const GIT_SAFE_GLOBAL_OPTIONS = new Set([
  "--literal-pathspecs",
  "--noglob-pathspecs",
  "--no-replace-objects",
  "--no-lazy-fetch",
  "--no-optional-locks",
  "--no-advice",
  "--no-pager",
  "-P",
  "-p",
]);
export const GIT_UNSAFE_PATHSPEC_OPTIONS = new Set(["--glob-pathspecs", "--icase-pathspecs"]);

/** Combined short checkout flags can hide `-f` behind `-b`/`-B`. */
export function checkoutForce(args: readonly string[]): boolean {
  return args.some((word) => {
    if (word === "--force") return true;
    if (!word.startsWith("-") || word.startsWith("--")) return false;
    for (const flag of word.slice(1)) {
      if (flag === "f") return true;
      // A b/B operand may contain the letter f; it is a branch name, not a flag.
      if (flag === "b" || flag === "B") return false;
    }
    return false;
  });
}

/** The clean flags that decide whether the command can delete anything. */
export function cleanOptions(args: readonly string[]): {
  force: boolean;
  dryRun: boolean;
  help: boolean;
} {
  const optionEnd = args.indexOf("--");
  const options = optionEnd < 0 ? args : args.slice(0, optionEnd);
  let force = false;
  let dryRun = false;
  let help = false;
  for (let i = 0; i < options.length; i++) {
    const word = options[i] ?? "";
    if (word === "--force") force = true;
    else if (word === "--dry-run") dryRun = true;
    else if (word === "--help") help = true;
    else if (word.startsWith("-") && !word.startsWith("--")) {
      const cluster = word.slice(1);
      for (let j = 0; j < cluster.length; j++) {
        const flag = cluster[j];
        if (flag === "f") force = true;
        else if (flag === "n") dryRun = true;
        else if (flag === "h") help = true;
        else if (flag === "e") {
          // -e takes an attached or following exclude pattern. `-en` is an
          // exclude pattern, not a dry-run flag.
          if (j + 1 === cluster.length) i++;
          break;
        }
      }
    }
  }
  return { force, dryRun, help };
}
