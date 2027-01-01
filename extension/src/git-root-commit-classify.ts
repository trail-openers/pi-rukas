/** Classify git forms that stage files or can move a branch. */

import { gitGlobalOptionSpan } from "./git-config-write-classify.ts";
import type { GitCallFound } from "./git-config-write-classify.ts";
import type { Word } from "./write-fence-bash-lex.ts";

export type RootCommitKind =
  | "add"
  | "commit"
  | "update-ref"
  | "branch-force"
  | "branch-create"
  | "branch-switch"
  | "branch-detach"
  | "branch-unknown"
  | "worktree-add";

export interface RootCommitCall {
  kind: RootCommitKind;
  branch?: Word;
  stdin?: boolean;
  switches?: boolean;
  /** The new linked worktree's path for worktree add -b/-B. */
  worktreePath?: Word;
}

export type RootCommitClassification =
  | { kind: "ignore" }
  | { kind: "unreadable" }
  | ({ kind: RootCommitKind } & Partial<RootCommitCall>);

function branchWord(word: Word | undefined): Word | undefined {
  if (word === undefined) return undefined;
  return {
    ...word,
    text: word.text.startsWith("refs/heads/") ? word.text.slice("refs/heads/".length) : word.text,
  };
}

function longName(text: string): string {
  const equals = text.indexOf("=");
  return equals === -1 ? text : text.slice(0, equals);
}

function longMatches(text: string, full: string, minimum = 3): boolean {
  const name = longName(text);
  return name === full || (name.length >= minimum && full.startsWith(name));
}

function unreadable(): RootCommitClassification {
  return { kind: "unreadable" };
}

function dynamicWord(word: Word | undefined): boolean {
  return word === undefined || word.dyn || word.glob === true;
}

function hasDynamic(rest: Word[]): boolean {
  return rest.some((word) => dynamicWord(word));
}

/** A single dynamic branch operand is judgeable; a dynamic option list is not. */
function simpleDynamicBranchOption(rest: Word[], short: string, long: string): boolean {
  if (
    rest.length === 2 &&
    (rest[0]?.text === short || rest[0]?.text === long) &&
    dynamicWord(rest[1])
  )
    return true;
  if (rest.length !== 1) return false;
  const word = rest[0];
  if (word === undefined || !dynamicWord(word)) return false;
  return (
    (word.text.startsWith(short) && word.text.length > short.length) ||
    word.text.startsWith(`${long}=`)
  );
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
        if (rest[i + 1] === undefined) return unreadable();
        i++;
        continue;
      }
      if (
        (word.text.startsWith("-m") && !word.text.startsWith("--")) ||
        word.text.startsWith("--message=")
      ) {
        continue;
      }
      return unreadable();
    }
    ref ??= word;
  }
  if (stdin) return { kind: "update-ref", stdin: true };
  if (ref === undefined) return unreadable();
  if (ref.text.startsWith("refs/") && !ref.text.startsWith("refs/heads/"))
    return { kind: "ignore" };
  return { kind: "update-ref", branch: branchWord(ref) };
}

const BRANCH_VALUED = ["--abbrev", "--format", "--sort", "--points-at", "--set-upstream-to"];
const BRANCH_BOOLEAN = [
  "--force",
  "--list",
  "--verbose",
  "--ignore-case",
  "--no-color",
  "--no-column",
  "--no-track",
  "--edit-description",
];

function forceLong(text: string): boolean {
  return longMatches(text, "--force", 5);
}

function branchForce(rest: Word[]): RootCommitClassification {
  if (hasDynamic(rest) && !simpleDynamicBranchOption(rest, "-f", "--force")) return unreadable();
  let force = false;
  for (const word of rest) {
    if (word.text === "--") break;
    if (
      (word.text.startsWith("-") && !word.text.startsWith("--") && word.text.includes("f")) ||
      forceLong(word.text)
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
      if (forceLong(text) || BRANCH_BOOLEAN.includes(text)) continue;
      const valued = BRANCH_VALUED.find((name) => text === name || text.startsWith(`${name}=`));
      if (valued !== undefined) {
        if (text === valued) {
          if (rest[i + 1] === undefined) return unreadable();
          i++;
        }
        continue;
      }
      return unreadable();
    }
    if (options && text.startsWith("-") && text !== "-") {
      if ([...text.slice(1)].every((letter) => "fvraq".includes(letter))) continue;
      return unreadable();
    }
    operands.push(word);
  }
  const branch = operands[0];
  if (branch === undefined || branch.text.startsWith("-")) return unreadable();
  return { kind: "branch-force", branch: branchWord(branch) };
}

interface BranchOption {
  found: boolean;
  branch?: Word;
  bad: boolean;
}

function branchOption(rest: Word[], short: "-B" | "-C" | "-b" | "-c", long: string): BranchOption {
  let selected: Word | undefined;
  let bad = false;
  const letter = short[1] ?? "";
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    const text = word.text;
    if (text === "--") break;
    let branch: Word | undefined;
    const longMatch =
      text === "--force" && long === "--force-create" ? false : longMatches(text, long);
    if (longMatch && text.includes("=")) {
      branch = { ...word, text: text.slice(text.indexOf("=") + 1) };
    } else if (text === short || longMatch) {
      branch = rest[i + 1];
    } else if (text.startsWith("-") && !text.startsWith("--")) {
      const at = text.indexOf(letter, 1);
      if (at >= 0) {
        const attached = text.slice(at + 1);
        branch = attached === "" ? rest[i + 1] : { ...word, text: attached };
      }
    }
    if (branch === undefined) continue;
    if (branch.text === "" || branch.text.startsWith("-")) {
      bad = true;
      continue;
    }
    selected = branch;
  }
  return { found: selected !== undefined || bad, branch: selected, bad };
}

const CHECKOUT_VALUED = [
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
  if (
    hasDynamic(rest) &&
    !simpleDynamicBranchOption(rest, forceShort, "--force-create") &&
    !simpleDynamicBranchOption(rest, createShort, createLong)
  )
    return unreadable();
  const forced = branchOption(rest, forceShort, "--force-create");
  const created = branchOption(rest, createShort, createLong);
  if (forced.bad || created.bad || (forced.found && created.found)) return unreadable();
  if (forced.found)
    return {
      kind: "branch-force",
      branch: branchWord(forced.branch),
      switches: true,
    };
  if (created.found) return { kind: "branch-create", branch: branchWord(created.branch) };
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
      if (branch === undefined || branch.text === "" || branch.text.startsWith("-"))
        return unreadable();
      return { kind: "branch-create", branch: branchWord(branch) };
    }
    if (CHECKOUT_VALUED.includes(text)) {
      if (rest[i + 1] === undefined) return unreadable();
      i++;
      continue;
    }
    if (text.startsWith("-")) continue;
    // `git switch` always names a branch. A one-operand `git checkout` may
    // instead be a pathspec, so only the known main branch is safe to treat as
    // a definite switch; every other operand leaves the current branch unknown.
    if (forceShort === "-C" || word.text === "main") {
      return { kind: "branch-switch", branch: branchWord(word) };
    }
    return { kind: "branch-unknown" };
  }
  return { kind: "ignore" };
}

const COMMIT_VALUED = [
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
  let dryRun = false;
  let statusOnly = true;
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    const text = word.text;
    if (options && text === "--") {
      options = false;
      statusOnly = false;
      continue;
    }
    if (!options) return { kind: "commit" };
    if (text === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (text === "--no-dry-run") {
      dryRun = false;
      statusOnly = false;
      continue;
    }
    if (text === "--help" || text === "-h") return { kind: "ignore" };
    if (text === "--status") continue;
    const valued = COMMIT_VALUED.find((name) =>
      name.startsWith("--")
        ? text === name || text.startsWith(`${name}=`)
        : text === name || (text.startsWith(name) && text.length > 2),
    );
    if (valued !== undefined) {
      statusOnly = false;
      if (text === valued) {
        if (rest[i + 1] === undefined) return { kind: "commit" };
        i++;
      }
      continue;
    }
    if (text.startsWith("-")) return { kind: "commit" };
    statusOnly = false;
  }
  if (dryRun) return { kind: "ignore" };
  if (statusOnly && rest.length === 1) return { kind: "ignore" };
  return { kind: "commit" };
}

function worktreeAdd(rest: Word[]): RootCommitClassification {
  if (hasDynamic(rest)) return { kind: "branch-unknown" };
  let branch: Word | undefined;
  let detach = false;
  const operands: Word[] = [];
  let options = true;
  const booleanOptions = new Set([
    "-f",
    "--force",
    "--no-force",
    "-q",
    "--quiet",
    "--no-quiet",
    "--checkout",
    "--no-checkout",
    "--lock",
    "--no-lock",
    "--track",
    "--no-track",
    "--guess-remote",
    "--no-guess-remote",
    "--relative-paths",
    "--no-relative-paths",
    "--no-orphan",
  ]);
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i];
    if (word === undefined) break;
    const text = word.text;
    if (options && text === "--") {
      options = false;
      continue;
    }
    if (options && (text === "-b" || text === "-B" || text === "--branch")) {
      const value = rest[++i];
      if (value === undefined) return { kind: "branch-unknown" };
      branch = value;
      continue;
    }
    if (options && text.startsWith("--branch=")) {
      branch = { ...word, text: text.slice("--branch=".length) };
      continue;
    }
    if (options && !text.startsWith("--") && /^-[bB].+/.test(text)) {
      branch = { ...word, text: text.slice(2) };
      continue;
    }
    if (options && (text === "-d" || text === "--detach" || text === "--orphan")) {
      detach = true;
      continue;
    }
    if (options && text === "--reason") {
      if (rest[++i] === undefined) return { kind: "branch-unknown" };
      continue;
    }
    if (options && text.startsWith("--reason=")) continue;
    if (options && text.startsWith("-")) {
      if (!booleanOptions.has(text)) return { kind: "branch-unknown" };
      continue;
    }
    operands.push(word);
  }
  const path = operands[0];
  if (
    detach ||
    branch === undefined ||
    path === undefined ||
    branch.text === "" ||
    branch.dyn ||
    branch.glob === true ||
    path.dyn ||
    path.glob === true
  )
    return { kind: "branch-unknown" };
  return { kind: "worktree-add", branch: branchWord(branch), worktreePath: path };
}

const BUILTINS = new Set(
  "add am apply archive bisect branch bundle cat-file check-attr check-ignore check-ref-format checkout checkout-index cherry cherry-pick clean clone column commit commit-tree config count-objects credential describe diff diff-files diff-index diff-tree difftool fetch fmt-merge-msg for-each-ref format-patch fsck gc grep hash-object help hook index-pack init init-db instaweb log ls-files ls-remote ls-tree mailinfo mailsplit merge merge-base merge-file merge-index merge-ours merge-recursive merge-subtree merge-tree mergetool mktag mktree mv name-rev notes pack-objects pack-redundant pack-refs patch-id prune prune-packed pull push read-tree rebase receive-pack reflog remote repack replace request-pull rerere reset restore rev-list rev-parse rm send-email send-pack shortlog show show-branch show-index show-ref stage stash status stripspace submodule switch tag unpack-objects update-index update-ref update-server-info upload-archive upload-pack var verify-commit verify-pack verify-tag whatchanged worktree write-tree".split(
    " ",
  ),
);

function environmentAlias(
  call: GitCallFound,
  ambient: NodeJS.ProcessEnv,
  sub: string,
): {
  found: boolean;
  target?: string;
} {
  const effective: Record<string, string> = {};
  for (const [key, value] of Object.entries(ambient))
    if (value !== undefined) effective[key] = value;
  for (const [key, word] of Object.entries(call.env)) effective[key] = word.text;
  let found = false;
  let target: string | undefined;
  for (const [key, value] of Object.entries(effective)) {
    if (key.startsWith("GIT_CONFIG_KEY_") && value.toLowerCase() === `alias.${sub}`.toLowerCase()) {
      found = true;
      target = effective[`GIT_CONFIG_VALUE_${key.slice("GIT_CONFIG_KEY_".length)}`];
    }
  }
  if (effective.GIT_CONFIG_PARAMETERS && /alias\./i.test(effective.GIT_CONFIG_PARAMETERS))
    found = true;
  return { found, target };
}

export function rootCommitAliasName(
  call: GitCallFound,
  ambientEnv: NodeJS.ProcessEnv = {},
): string | undefined {
  if (call.unlexable) return undefined;
  const span = gitGlobalOptionSpan(call.args.map((word) => word.text));
  if (!span.ok || span.span >= call.args.length) return undefined;
  const sub = call.args[span.span]?.text ?? "";
  if (sub.startsWith("-") || BUILTINS.has(sub) || environmentAlias(call, ambientEnv, sub).found) {
    return undefined;
  }
  return sub;
}

/** Classify one invocation; unrelated reads and new-branch forms are ignored. */
export function rootCommitClassification(
  call: GitCallFound,
  ambientEnv: NodeJS.ProcessEnv = {},
  resolveEnvironmentAliases = true,
): RootCommitClassification {
  if (call.unlexable) return unreadable();
  const span = gitGlobalOptionSpan(call.args.map((word) => word.text));
  if (!span.ok) return unreadable();
  if (span.span >= call.args.length) return { kind: "ignore" };
  const sub = call.args[span.span]?.text ?? "";
  if (sub.startsWith("-")) return unreadable();
  const rest = call.args.slice(span.span + 1);
  if (resolveEnvironmentAliases && !BUILTINS.has(sub)) {
    const alias = environmentAlias(call, ambientEnv, sub);
    if (alias.found) {
      const target = alias.target;
      if (target === undefined || !/^[A-Za-z][A-Za-z0-9-]*$/.test(target)) return unreadable();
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
  if (sub === "worktree" && rest[0]?.text === "add") return worktreeAdd(rest.slice(1));
  if (sub === "worktree" && rest[0]?.text === "switch") return { kind: "branch-unknown" };
  return resolveEnvironmentAliases ? { kind: "ignore" } : unreadable();
}
