/** Command-wide target safety for commands with more than one publish segment. */

const GH_TEXT_VERBS = new Set(["create", "edit", "comment", "review"]);
const GIT_VALUE_GLOBALS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source",
  "--shallow-file",
]);

function gitVerb(words: readonly string[]): string | undefined {
  let i = 1;
  while (i < words.length) {
    const word = words[i] ?? "";
    if (GIT_VALUE_GLOBALS.has(word)) {
      i += 2;
      continue;
    }
    if (word.startsWith("-")) {
      i += 1;
      continue;
    }
    return word;
  }
  return undefined;
}

function program(words: readonly string[], name: string): boolean {
  return words.some((word) => word === name || word.endsWith(`/${name}`));
}

function publishSegment(words: readonly string[], pushVerb: string | undefined): boolean {
  if (program(words, "gh")) {
    // An API call is conservatively a publish segment even when its method is
    // not a write; a command-wide private answer must not exempt another one.
    return words.includes("api") || words.some((word) => GH_TEXT_VERBS.has(word));
  }
  if (program(words, "git")) {
    const verb = gitVerb(words);
    return verb === "commit" || verb === "commit-tree" || verb === pushVerb;
  }
  return false;
}

/**
 * A single private answer cannot license every surface in a chain. When more
 * than one publish segment is present, the resolver returns an unknown target
 * instead of choosing the first repository and skipping the whole scan.
 */
export function multiplePublishSegments(
  lines: readonly (readonly string[])[],
  pushVerb: string | undefined,
): { reason: string } | undefined {
  return lines.filter((words) => publishSegment(words, pushVerb)).length > 1
    ? { reason: "the command contains more than one publish surface" }
    : undefined;
}
