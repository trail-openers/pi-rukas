/** Tool policy for the one read-only headless ask child. */

import { execFileSync } from "node:child_process";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { optionName } from "./ask-command-options.ts";
import { askBashReadOnly } from "./ask-read-only-bash.ts";
import { ASK_READ_ONLY_ENV } from "./ask-read-only.ts";
import { simpleCommands } from "./bash-destructive-write.ts";
import { gitCalls, gitConfigWriteCall, gitGlobalOptionSpan } from "./git-config-write-classify.ts";
import { codebaseMemoryProject } from "./reviewer-tree.ts";
import { expandHome, isInside, safeResolve } from "./write-fence-path.ts";

export { ASK_READ_ONLY_ENV, askBashReadOnly };

// Web fetches are not confined: redirects can reach internal services. Codemode
// stays available because its nested tool calls pass through these same hooks.
const DIRECT_READ_TOOLS = new Set(["read", "rg", "list", "forge_read", "codemode"]);
const CODE_INDEX_READ_TOOLS = new Set([
  "mcp__codebase_memory__search_code",
  "mcp__codebase_memory__search_graph",
  "mcp__codebase_memory__trace_path",
  "mcp__codebase_memory__detect_changes",
  "mcp__codebase_memory__get_code_snippet",
  "mcp__codebase_memory__get_architecture",
  "mcp__codebase_memory__query_graph",
  "mcp__codebase_memory__get_file_outline",
  "mcp__codebase_memory__check_index_coverage",
  "mcp__codebase_memory__list_projects",
  "mcp__codebase_memory__index_status",
  "mcp__codebase_memory__compare_graphs",
]);
const FORGE_READ_VERBS = new Set([
  "issue_view",
  "issue_comments",
  "issue_list",
  "issue_search",
  "pr_view",
  "pr_list",
  "pr_reviews",
  "pr_checks",
  "pr_diff",
  "ci_run",
  "ci_run_log",
  "label_list",
  "repo_settings",
]);

function objectInput(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

function pathInsideRoot(raw: string, root: string): boolean {
  if (raw === "" || raw.startsWith("~")) return false;
  const resolved = safeResolve(path.isAbsolute(raw) ? raw : path.resolve(root, raw));
  const realRoot = safeResolve(root);
  return resolved !== undefined && realRoot !== undefined && isInside(resolved, realRoot);
}

function askRoots(): string[] {
  const roots: string[] = [];
  for (const entry of [
    process.cwd(),
    process.env.PI_ENSEMBLE_WRITE_ROOT,
    process.env.PI_ENSEMBLE_CHILD_TMP,
  ]) {
    if (entry === undefined || !path.isAbsolute(entry)) continue;
    const resolved = safeResolve(entry);
    if (resolved !== undefined && !roots.includes(resolved)) roots.push(resolved);
  }
  return roots;
}

function pathInsideAskRoots(raw: string): boolean {
  if (raw === "/dev/null") return true;
  if (raw === "" || raw.startsWith("~")) return false;
  const resolved = safeResolve(path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw));
  return resolved !== undefined && askRoots().some((root) => isInside(resolved, root));
}

/** Reject absolute/relative path escapes in shell arguments, including option values. */
function commandPathsInsideRoots(command: string): boolean {
  for (const words of simpleCommands(command)) {
    for (const word of words) {
      const candidates = [word];
      const equal = word.indexOf("=");
      if (equal >= 0) candidates.push(word.slice(equal + 1));
      const attached = /^-([A-Za-z]+)([./].*)$/.exec(word);
      if (attached?.[2] !== undefined) candidates.push(attached[2]);
      for (const candidate of candidates) {
        if (candidate === "" || candidate.startsWith("~")) return false;
        if (!candidate.startsWith("/") && !candidate.includes("/") && !candidate.startsWith("."))
          continue;
        if (!pathInsideAskRoots(candidate)) return false;
      }
    }
  }
  return true;
}

function directReadPathsAllowed(toolName: string, input: Record<string, unknown>): boolean {
  if (!["read", "rg", "list"].includes(toolName)) return true;
  for (const key of ["path", "filePath", "file"]) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !pathInsideAskRoots(value)) return false;
  }
  const paths = input.paths;
  return (
    paths === undefined ||
    (Array.isArray(paths) &&
      paths.every((entry) => typeof entry === "string" && pathInsideAskRoots(entry)))
  );
}

function resolveCandidate(raw: string): string | undefined {
  const expanded = expandHome(raw);
  return safeResolve(path.isAbsolute(expanded) ? expanded : path.resolve(process.cwd(), expanded));
}

function protectedRoots(): string[] {
  return (process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS ?? "")
    .split(":")
    .filter((entry) => entry !== "")
    .map(resolveCandidate)
    .filter((entry): entry is string => entry !== undefined);
}

/** Whether any string in an input names a credential/config path or its parent. */
function referencesProtectedPath(input: unknown): boolean {
  const roots = protectedRoots();
  if (roots.length === 0) return false;
  const visit = (value: unknown): boolean => {
    if (typeof value === "string") {
      if (value.startsWith("~")) return true;
      const candidates = value.includes("=")
        ? [value, value.slice(value.indexOf("=") + 1)]
        : [value];
      return candidates.some((candidate) => {
        const globAt = candidate.search(/[*?[\]{}]/);
        if (globAt >= 0) {
          const prefix = resolveCandidate(candidate.slice(0, globAt) || ".");
          return prefix !== undefined
            ? roots.some((root) => isInside(root, prefix) || isInside(prefix, root))
            : true;
        }
        const resolved = resolveCandidate(candidate);
        if (resolved === undefined) return true;
        return roots.some((root) => isInside(resolved, root) || isInside(root, resolved));
      });
    }
    if (Array.isArray(value)) return value.some(visit);
    if (typeof value === "object" && value !== null) return Object.values(value).some(visit);
    return false;
  };
  return visit(input);
}

function bashReferencesProtectedPath(command: string): boolean {
  const commands = simpleCommands(command);
  if (referencesProtectedPath(commands)) return true;
  // rg/grep search cwd recursively when no path is supplied.
  return (
    referencesProtectedPath(process.cwd()) &&
    commands.some((words) => words.some((word) => ["rg", "grep"].includes(path.basename(word))))
  );
}

/**
 * Git config reads follow include.path unless --no-includes is explicit. The
 * included file is not named in the shell command, so the literal path checks
 * above cannot see a credential file reached through one. Judge the Git calls
 * with the same parser used by the config-write guard and fail closed when the
 * command cannot be parsed.
 */
function configReadCanFollowIncludes(command: string): boolean {
  let calls: ReturnType<typeof gitCalls>;
  try {
    calls = gitCalls(command);
  } catch {
    return true;
  }
  return calls.some((call) => {
    if (call.unlexable) return true;
    const verdict = gitConfigWriteCall(call.args);
    if (verdict.sub !== "config" || verdict.verdict !== "read") return false;
    const words = call.args.map((word) => word.text);
    const span = gitGlobalOptionSpan(words);
    if (!span.ok) return true;
    const rest = words.slice(span.span + 1);
    const includes = rest.some((word) => optionName(word) === "--includes");
    const noIncludes = rest.some((word) => optionName(word) === "--no-includes");
    return includes || !noIncludes;
  });
}

function projectCandidates(root: string): Set<string> {
  const projects = new Set([codebaseMemoryProject(root)]);
  try {
    const common = execFileSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-C",
        root,
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ],
      {
        encoding: "utf8",
        timeout: 10_000,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ).trim();
    if (common !== "" && path.basename(common) === ".git") {
      projects.add(codebaseMemoryProject(path.dirname(common)));
    }
  } catch {
    // A plain directory has no main-worktree alias; the current project is enough.
  }
  return projects;
}

function codeIndexAllowed(
  event: { toolName: string; input: unknown },
  projects: ReadonlySet<string>,
): boolean {
  if (!CODE_INDEX_READ_TOOLS.has(event.toolName)) return false;
  const input = objectInput(event.input);
  const root = process.cwd();
  for (const key of ["project", "base_project", "target_project"]) {
    const value = input[key];
    if (value !== undefined && (typeof value !== "string" || !projects.has(value))) return false;
  }
  for (const key of ["path", "path_filter", "file_path", "file_pattern"]) {
    const value = input[key];
    if (value !== undefined && (typeof value !== "string" || !pathInsideRoot(value, root)))
      return false;
  }
  for (const key of ["paths", "scopes"]) {
    const value = input[key];
    if (
      value !== undefined &&
      (!Array.isArray(value) ||
        !value.every((entry) => typeof entry === "string" && pathInsideRoot(entry, root)))
    )
      return false;
  }
  return true;
}

function refusal(reason: string): { block: true; reason: string } {
  return { block: true, reason };
}

/** Register the ask-only guard. It is inert for every other child role. */
export function registerAskReadOnlyGuard(pi: ExtensionAPI): void {
  if (process.env[ASK_READ_ONLY_ENV] !== "1") return;
  const projects = projectCandidates(process.cwd());
  pi.on("tool_call", async (event) => {
    try {
      const toolName = event.toolName;
      if (toolName === "bash") {
        const command = objectInput(event.input).command;
        if (typeof command === "string" && configReadCanFollowIncludes(command)) {
          return refusal(
            "Refused: ask may not read Git config with includes enabled; use --no-includes.",
          );
        }
        if (
          typeof command !== "string" ||
          !askBashReadOnly(command) ||
          !commandPathsInsideRoots(command) ||
          bashReferencesProtectedPath(command)
        ) {
          return refusal(
            "Refused: ask is read-only; only read-only inspection commands are allowed.",
          );
        }
        return undefined;
      }
      const input = objectInput(event.input);
      if (!directReadPathsAllowed(toolName, input)) {
        return refusal("Refused: ask may read only the checkout and its session scratch.");
      }
      const protectedInput =
        (toolName === "rg" || toolName === "read") && input.path === undefined
          ? { ...input, path: process.cwd() }
          : event.input;
      if ((toolName === "read" || toolName === "rg") && referencesProtectedPath(protectedInput)) {
        return refusal("Refused: ask may not read credential config paths.");
      }
      if (
        toolName === "rg" &&
        ["pre", "hostnameBin", "--pre", "--hostname-bin"].some((key) =>
          Object.hasOwn(objectInput(event.input), key),
        )
      ) {
        return refusal("Refused: ask may not execute rg helper commands.");
      }
      if (toolName === "forge_read" && !FORGE_READ_VERBS.has(String(input.verb ?? ""))) {
        return refusal("Refused: ask may use forge reads only.");
      }
      if (toolName === "webfetch" && input.method !== undefined && input.method !== "GET") {
        return refusal("Refused: ask may perform read-only web fetches only.");
      }
      if (DIRECT_READ_TOOLS.has(toolName)) return undefined;
      if (toolName.startsWith("mcp__codebase_memory__")) {
        return codeIndexAllowed(event, projects)
          ? undefined
          : refusal("Refused: ask may read only the current checkout's code index.");
      }
      if (toolName.startsWith("mcp__")) {
        const tool = pi.getAllTools().find((candidate) => candidate.name === toolName);
        if (tool?.annotations?.readOnlyHint === true) return undefined;
      }
      return refusal("Refused: ask is read-only; this tool is not available.");
    } catch {
      return refusal("Refused: ask could not judge this tool call.");
    }
  });
}
