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

function branchForce(rest: Word[]): RootCommitClassification {
  let force = false;
  for (const word of rest) {
    if (word.text === "--") break;
    if (
      (word.text.startsWith("-") && !word.text.startsWith("--") && word.text.includes("f")) ||
      word.text === "--force" ||
      word.text.startsWith("--force=")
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
      if (BRANCH_BOOLEAN_OPTIONS.includes(text)) continue;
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
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    const text = word.text;
    let branch: Word | undefined;
    const shortAt =
      text.startsWith("-") && !text.startsWith("--") ? text.indexOf(short[1] ?? "", 1) : -1;
    if (text === short || (long !== undefined && text === long)) {
      branch = rest[i + 1];
    } else if (shortAt >= 0) {
      const attached = text.slice(shortAt + 1);
      branch = attached === "" ? rest[i + 1] : { ...word, text: attached };
    } else if (long !== undefined && text.startsWith(`${long}=`)) {
      branch = { ...word, text: text.slice(long.length + 1) };
    }
    if (branch === undefined) continue;
    if (branch.text === "" || branch.text.startsWith("-")) return { kind: "unreadable" };
    return {
      kind,
      branch: branchWord(branch),
      ...(kind === "branch-force" ? { switches: true } : {}),
    };
  }
  return { kind: "ignore" };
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
  if (forced.kind !== "ignore") return forced;
  const created = optionBranch(rest, createShort, "branch-create", createLong);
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
    return { kind: "branch-create", branch: branchWord(word) };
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
    if (["--help", "-h", "--dry-run", "--status"].includes(text)) return { kind: "ignore" };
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

/** Classify one invocation; unrelated git read and branch-creation forms are ignored. */
export function rootCommitClassification(call: GitCallFound): RootCommitClassification {
  if (call.unlexable) return { kind: "unreadable" };
  const span = gitGlobalOptionSpan(call.args.map((word) => word.text));
  if (!span.ok) return { kind: "unreadable" };
  if (span.span >= call.args.length) return { kind: "ignore" };
  const sub = call.args[span.span]?.text ?? "";
  if (sub.startsWith("-")) return { kind: "unreadable" };
  const rest = call.args.slice(span.span + 1);
  if (sub === "add") return { kind: "add" };
  if (sub === "commit") return commit(rest);
  if (sub === "update-ref") return updateRef(rest);
  if (sub === "branch") return branchForce(rest);
  if (sub === "checkout") return checkoutOrSwitch(rest, "-B", "-b", "--branch");
  if (sub === "switch") return checkoutOrSwitch(rest, "-C", "-c", "--create");
  // commit-tree creates an object, not a branch. Its branch-moving half is
  // judged independently when the command also runs update-ref.
  return { kind: "ignore" };
}
