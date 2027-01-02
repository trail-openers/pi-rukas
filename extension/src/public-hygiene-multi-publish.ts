/** Command-wide target safety for commands with more than one publish segment. */

import { quoteWord } from "./bash-redirects.ts";
import type { Target } from "./public-hygiene-target.ts";
import type { RepoTarget } from "./public-hygiene-visibility.ts";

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

function isRepoTarget(target: Target): target is RepoTarget {
  return "owner" in target && "repo" in target;
}

function sameRepository(a: RepoTarget, b: RepoTarget): boolean {
  return a.owner === b.owner && a.repo === b.repo && a.host === b.host;
}

/**
 * Resolve every publish segment before allowing a private answer to exempt the
 * whole command. Re-quoting one argv at a time reuses the ordinary resolver,
 * including its remote and flag parsing, instead of guessing target identity
 * from command text.
 */
export async function resolveMultiplePublishTargets(
  lines: readonly (readonly string[])[],
  pushVerb: string | undefined,
  resolve: (command: string) => Promise<Target>,
): Promise<Target | undefined> {
  const commands = lines.filter((words) => words.length > 0);
  const segments = commands.filter((words) => publishSegment(words, pushVerb));
  if (segments.length <= 1) return undefined;
  // A `cd`, remote mutation, or any other intervening command can change the
  // target between publishes. Only a chain made entirely of publish segments
  // can share one resolved private answer.
  if (segments.length !== commands.length) {
    return { reason: "the command contains more than one publish surface" };
  }
  const targets: RepoTarget[] = [];
  for (const words of segments) {
    const target = await resolve(words.map((word) => quoteWord(word)).join(" "));
    if (!isRepoTarget(target)) {
      return { reason: "the command contains more than one publish surface" };
    }
    targets.push(target);
  }
  const first = targets[0];
  if (first !== undefined && targets.every((target) => sameRepository(first, target))) {
    return first;
  }
  return { reason: "the command contains more than one publish surface" };
}
