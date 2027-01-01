/** Classify the git invocations that can stage or move a protected branch. */

import { gitGlobalOptionSpan } from "./git-config-write-classify.ts";
import type { GitCallFound } from "./git-config-write-classify.ts";
import type { Word } from "./write-fence-bash-lex.ts";

export type RootCommitKind =
  | "add"
  | "commit"
  | "update-ref"
  | "branch-force"
  | "branch-create"
  | "branch-detach"
  | "branch-unknown";

export interface RootCommitCall {
  kind: RootCommitKind;
  /** The branch operand, when the form names one. */
  branch?: Word;
  /** An update-ref --stdin can name any branch without exposing it in argv. */
  stdin?: boolean;
  /** checkout/switch -B/-C also changes the current branch after a successful call. */
  switches?: boolean;
}

export type RootCommitClassification =
  | { kind: "ignore" }
  | { kind: "unreadable" }
  | ({ kind: RootCommitKind } & Partial<RootCommitCall>);

function branchWord(word: Word | undefined): Word | undefined {
  if (word === undefined) return undefined;
  const text = word.text;
  if (text === "HEAD") return word;
  return {
    ...word,
    text: text.startsWith("refs/heads/") ? text.slice("refs/heads/".length) : text,
  };
}

function longOptionName(text: string): string {
  const equals = text.indexOf("=");
  return equals === -1 ? text : text.slice(0, equals);
}

/** Git accepts an unambiguous long-option abbreviation. */
function longOptionMatches(text: string, full: string): boolean {
  const name = longOptionName(text);
  return name === full || (name.length >= 3 && full.startsWith(name));
}

function updateRef(rest: Word[]): RootCommitClassification {
  let stdin = false;
  let ref: Word | undefined;
  let options = true;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    if (options && word.text === "--") {
      options = false;
      continue;
    }
    if (options && word.text.startsWith("-") && word.text !== "-") {
      if (word.text === "--stdin") {
        stdin = true;
        continue;
      }
      if (["--no-deref", "-z", "-d", "--delete"].includes(word.text)) continue;
      if (word.text === "-m" || word.text === "--message") {
        if (rest[i + 1] === undefined) return { kind: "unreadable" };
        i++;
        continue;
      }
      if (
        (word.text.startsWith("-m") && !word.text.startsWith("--")) ||
        word.text.startsWith("--message=")
      ) {
        continue;
      }
      return { kind: "unreadable" };
    }
    if (ref === undefined) ref = word;
  }
  if (stdin) return { kind: "update-ref", stdin: true };
  if (ref === undefined) return { kind: "unreadable" };
  if (ref.text.startsWith("refs/") && !ref.text.startsWith("refs/heads/")) {
    return { kind: "ignore" };
  }
  return { kind: "update-ref", branch: branchWord(ref) };
}

const BRANCH_VALUE_OPTIONS = ["--abbrev", "--format", "--sort", "--points-at", "--set-upstream-to"];
const BRANCH_BOOLEAN_OPTIONS = [
  "--force",
  "--list",
  "--verbose",
  "--ignore-case",
  "--no-color",
  "--no-column",
  "--no-track",
  "--edit-description",
];

function forceLongOption(text: string): boolean {
  const name = longOptionName(text);
  return name === "--force" || (name.length >= "--forc".length && "--force".startsWith(name));
}

function branchForce(rest: Word[]): RootCommitClassification {
  let force = false;
  for (const word of rest) {
    if (word.text === "--") break;
    if (
      (word.text.startsWith("-") && !word.text.startsWith("--") && word.text.includes("f")) ||
      forceLongOption(word.text)
    ) {
      force = true;
    }
  }
  if (!force) return { kind: "ignore" };

  const operands: Word[] = [];
  let options = true;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    const text = word.text;
    if (options && text === "--") {
      options = false;
      continue;
    }
    if (options && text.startsWith("--")) {
      if (forceLongOption(text) || BRANCH_BOOLEAN_OPTIONS.includes(text)) continue;
      const valued = BRANCH_VALUE_OPTIONS.find(
        (name) => text === name || text.startsWith(`${name}=`),
      );
      if (valued !== undefined) {
        if (text === valued) {
          if (rest[i + 1] === undefined) return { kind: "unreadable" };
          i++;
        }
        continue;
      }
      // Optional-valued and unknown options can hide the branch operand. Refuse
      // rather than guessing which non-option word git treats as the branch.
      return { kind: "unreadable" };
    }
    if (options && text.startsWith("-") && text !== "-") {
      const cluster = text.slice(1);
      if ([...cluster].every((letter) => "fvra".includes(letter))) continue;
      return { kind: "unreadable" };
    }
    operands.push(word);
  }
  const branch = operands[0];
  if (branch === undefined || branch.text.startsWith("-")) return { kind: "unreadable" };
  return { kind: "branch-force", branch: branchWord(branch) };
}

function optionBranch(
  rest: Word[],
  short: "-B" | "-C" | "-b" | "-c",
  kind: "branch-force" | "branch-create",
  long?: string,
): RootCommitClassification {
  let selected: Word | undefined;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    const text = word.text;
    if (text === "--") break;
    let branch: Word | undefined;
    const shortAt =
      text.startsWith("-") && !text.startsWith("--") ? text.indexOf(short[1] ?? "", 1) : -1;
    const longMatch = long !== undefined && longOptionMatches(text, long);
    if (longMatch && text.includes("=")) {
      branch = { ...word, text: text.slice(text.indexOf("=") + 1) };
    } else if (text === short || longMatch) {
      branch = rest[i + 1];
    } else if (shortAt >= 0) {
      const attached = text.slice(shortAt + 1);
      branch = attached === "" ? rest[i + 1] : { ...word, text: attached };
    } else {
      continue;
    }
    if (branch === undefined || branch.text === "" || branch.text.startsWith("-")) {
      return { kind: "unreadable" };
    }
    // Git uses the last occurrence of a repeated branch option. Keeping the
    // last one also makes a later protected operand visible to the guard.
    selected = branch;
  }
  if (selected === undefined) return { kind: "ignore" };
  return {
    kind,
    branch: branchWord(selected),
    ...(kind === "branch-force" ? { switches: true } : {}),
  };
}

const CHECKOUT_VALUE_OPTIONS = [
  "--conflict",
  "--unified",
  "--inter-hunk-context",
  "--pathspec-from-file",
  "-U",
];

function checkoutOrSwitch(
  rest: Word[],
  forceShort: "-B" | "-C",
  createShort: "-b" | "-c",
  createLong: string,
): RootCommitClassification {
  const forced = optionBranch(rest, forceShort, "branch-force", "--force-create");
  const created = optionBranch(rest, createShort, "branch-create", createLong);
  if (forced.kind !== "ignore" && created.kind !== "ignore") return { kind: "unreadable" };
  if (forced.kind !== "ignore") return forced;
  if (created.kind !== "ignore") return created;
  // A plain checkout/switch also changes the current branch. A pathspec after
  // `--` is not a branch and is deliberately left to the destructive-git guard.
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    const text = word.text;
    if (text === "--") return { kind: "ignore" };
    if (text === "--detach") return { kind: "branch-detach" };
    if (text === "-") return { kind: "branch-unknown" };
    if (text === "--orphan" || text.startsWith("--orphan=")) {
      const branch =
        text === "--orphan" ? rest[i + 1] : { ...word, text: text.slice("--orphan=".length) };
      if (branch === undefined || branch.text === "" || branch.text.startsWith("-")) {
        return { kind: "unreadable" };
      }
      return { kind: "branch-create", branch: branchWord(branch) };
    }
    if (CHECKOUT_VALUE_OPTIONS.includes(text)) {
      if (rest[i + 1] === undefined) return { kind: "unreadable" };
      i++;
      continue;
    }
    if (text.startsWith("-")) continue;
    // With one operand git may be restoring a path rather than switching
    // branches. Do not turn that ambiguous operand into known branch state.
    return { kind: "branch-unknown" };
  }
  return { kind: "ignore" };
}

const COMMIT_VALUE_OPTIONS = [
  "-m",
  "--message",
  "-F",
  "--file",
  "-C",
  "--reuse-message",
  "--author",
  "--date",
  "--cleanup",
  "-S",
  "--gpg-sign",
  "--fixup",
  "--squash",
  "--template",
  "--pathspec-from-file",
  "--trailer",
];

function commit(rest: Word[]): RootCommitClassification {
  let options = true;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    const text = word.text;
    if (options && text === "--") {
      options = false;
      continue;
    }
    if (!options) return { kind: "commit" };
    // These are read-only only when they are options, not values of -m/-F/... .
    if (["--help", "-h", "--dry-run"].includes(text)) return { kind: "ignore" };
    const long = COMMIT_VALUE_OPTIONS.find(
      (name) => name.startsWith("--") && (text === name || text.startsWith(`${name}=`)),
    );
    const short = COMMIT_VALUE_OPTIONS.find(
      (name) => name.length === 2 && (text === name || (text.startsWith(name) && text.length > 2)),
    );
    const valued = long ?? short;
    if (valued !== undefined) {
      if (text === valued) {
        if (rest[i + 1] === undefined) return { kind: "commit" };
        i++;
      }
      continue;
    }
    // An unknown option is conservatively a commit-creating form. In particular,
    // do not let an option value that happens to be --dry-run hide a real commit.
    return { kind: "commit" };
  }
  return { kind: "commit" };
}

interface EnvironmentAlias {
  found: boolean;
  target?: string;
}

function environmentAlias(
  call: GitCallFound,
  ambient: NodeJS.ProcessEnv,
  sub: string,
): EnvironmentAlias {
  const effective: Record<string, string> = {};
  for (const [key, value] of Object.entries(ambient)) {
    if (value !== undefined) effective[key] = value;
  }
  for (const [key, word] of Object.entries(call.env)) effective[key] = word.text;
  let found = false;
  let target: string | undefined;
  for (const [key, value] of Object.entries(effective)) {
    if (key.startsWith("GIT_CONFIG_KEY_") && value.toLowerCase() === `alias.${sub}`.toLowerCase()) {
      found = true;
      target = effective[`GIT_CONFIG_VALUE_${key.slice("GIT_CONFIG_KEY_".length)}`];
    }
  }
  // The parameters form is not parsed here; an unreadable alias is safer than
  // treating its verb as a read. The KEY/VALUE form above covers the common case.
  if (effective.GIT_CONFIG_PARAMETERS && /alias\./i.test(effective.GIT_CONFIG_PARAMETERS)) {
    found = true;
  }
  return { found, target };
}

const GIT_BUILTIN_SUBCOMMANDS = new Set(
  "add am apply archive bisect branch bundle cat-file check-attr check-ignore check-ref-format checkout checkout-index cherry cherry-pick clean clone column commit commit-tree config count-objects credential describe diff diff-files diff-index diff-tree difftool fetch fmt-merge-msg for-each-ref format-patch fsck gc grep hash-object help hook index-pack init init-db instaweb log ls-files ls-remote ls-tree mailinfo mailsplit merge merge-base merge-file merge-index merge-ours merge-recursive merge-subtree merge-tree mergetool mktag mktree mv name-rev notes pack-objects pack-redundant pack-refs patch-id prune prune-packed pull push read-tree rebase receive-pack reflog remote repack replace request-pull rerere reset restore rev-list rev-parse rm send-email send-pack shortlog show show-branch show-index show-ref stage stash status stripspace submodule switch tag unpack-objects update-index update-ref update-server-info upload-archive upload-pack var verify-commit verify-pack verify-tag whatchanged worktree write-tree".split(
    " ",
  ),
);

/** The unknown verb a repository alias could replace, if one is present. */
export function rootCommitAliasName(
  call: GitCallFound,
  ambientEnv: NodeJS.ProcessEnv = {},
): string | undefined {
  if (call.unlexable) return undefined;
  const span = gitGlobalOptionSpan(call.args.map((word) => word.text));
  if (!span.ok || span.span >= call.args.length) return undefined;
  const sub = call.args[span.span]?.text ?? "";
  if (
    sub.startsWith("-") ||
    GIT_BUILTIN_SUBCOMMANDS.has(sub) ||
    environmentAlias(call, ambientEnv, sub).found
  ) {
    return undefined;
  }
  return sub;
}

/** Classify one invocation; unrelated git read and branch-creation forms are ignored. */
export function rootCommitClassification(
  call: GitCallFound,
  ambientEnv: NodeJS.ProcessEnv = {},
  resolveEnvironmentAliases = true,
): RootCommitClassification {
  if (call.unlexable) return { kind: "unreadable" };
  const span = gitGlobalOptionSpan(call.args.map((word) => word.text));
  if (!span.ok) return { kind: "unreadable" };
  if (span.span >= call.args.length) return { kind: "ignore" };
  const sub = call.args[span.span]?.text ?? "";
  if (sub.startsWith("-")) return { kind: "unreadable" };
  const rest = call.args.slice(span.span + 1);
  // An unknown verb may be an alias supplied through the environment. Git
  // resolves that alias after argv parsing, so do not mistake it for a read.
  if (resolveEnvironmentAliases && !GIT_BUILTIN_SUBCOMMANDS.has(sub)) {
    const alias = environmentAlias(call, ambientEnv, sub);
    if (alias.found) {
      const target = alias.target;
      if (target === undefined || !/^[A-Za-z][A-Za-z0-9-]*$/.test(target)) {
        return { kind: "unreadable" };
      }
      const args = call.args.map((word, index) =>
        index === span.span ? { ...word, text: target } : word,
      );
      return rootCommitClassification({ ...call, args }, {}, false);
    }
  }
  if (sub === "add" || sub === "stage") return { kind: "add" };
  if (sub === "commit") return commit(rest);
  if (sub === "update-ref") return updateRef(rest);
  if (sub === "branch") return branchForce(rest);
  if (sub === "checkout") return checkoutOrSwitch(rest, "-B", "-b", "--branch");
  if (sub === "switch") return checkoutOrSwitch(rest, "-C", "-c", "--create");
  // commit-tree creates an object, not a branch. Its branch-moving half is
  // judged independently when the command also runs update-ref.
  return { kind: "ignore" };
}
