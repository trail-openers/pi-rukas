/** Read-only tool policy for a headless ask child. */

import { execFileSync } from "node:child_process";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { askBashReadOnly } from "./ask-read-only-bash.ts";
import { simpleCommands } from "./bash-destructive-write.ts";
import { codebaseMemoryProject } from "./reviewer-tree.ts";
import { expandHome, isInside, safeResolve } from "./write-fence-path.ts";

export { askBashReadOnly };

export const ASK_READ_ONLY_ENV = "PI_ENSEMBLE_ASK_READ_ONLY";

// Codemode is allowed because its nested tool calls pass through this same hook.
const DIRECT_READ_TOOLS = new Set(["read", "rg", "list", "webfetch", "forge_read", "codemode"]);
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
function objectInput(input: unknown): Record<string, unknown> {
  return typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
}

function pathInsideRoot(raw: string, root: string): boolean {
  if (raw === "" || raw.startsWith("~")) return false;
  const resolved = safeResolve(path.isAbsolute(raw) ? raw : path.resolve(root, raw));
  const realRoot = safeResolve(root);
  return resolved !== undefined && realRoot !== undefined && isInside(resolved, realRoot);
}

function resolveCandidate(raw: string): string | undefined {
  const expanded = expandHome(raw);
  return safeResolve(path.isAbsolute(expanded) ? expanded : path.resolve(process.cwd(), expanded));
}

function referencesProtectedPath(input: unknown): boolean {
  const roots = (process.env.PI_ENSEMBLE_FORGE_PROTECTED_PATHS ?? "")
    .split(":")
    .filter((entry) => entry !== "")
    .map(resolveCandidate)
    .filter((entry): entry is string => entry !== undefined);
  const visit = (value: unknown): boolean => {
    if (typeof value === "string") {
      const candidates = value.includes("=")
        ? [value, value.slice(value.indexOf("=") + 1)]
        : [value];
      return candidates.some((candidate) => {
        const globAt = candidate.search(/[*?[\]{}]/);
        if (globAt >= 0) {
          const prefix = resolveCandidate(candidate.slice(0, globAt) || ".");
          return prefix !== undefined
            ? roots.some((root) => root.startsWith(prefix))
            : roots.length > 0;
        }
        const resolved = resolveCandidate(candidate);
        if (resolved === undefined) return roots.length > 0;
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
  // rg/grep search cwd recursively when no path is supplied. A protected root
  // below cwd makes that implicit search unsafe even without a literal path.
  return (
    referencesProtectedPath(process.cwd()) &&
    commands.some((words) => words.some((word) => ["rg", "grep"].includes(path.basename(word))))
  );
}

function projectCandidates(root: string): Set<string> {
  const projects = new Set([codebaseMemoryProject(root)]);
  try {
    const common = execFileSync(
      "git",
      ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] },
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
  return true;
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
        if (
          typeof command !== "string" ||
          !askBashReadOnly(command) ||
          bashReferencesProtectedPath(command)
        ) {
          return {
            block: true,
            reason: "Refused: ask is read-only; only read-only inspection commands are allowed.",
          };
        }
        return undefined;
      }
      const input = objectInput(event.input);
      const protectedInput =
        toolName === "rg" && input.path === undefined
          ? { ...input, path: process.cwd() }
          : event.input;
      if ((toolName === "read" || toolName === "rg") && referencesProtectedPath(protectedInput)) {
        return { block: true, reason: "Refused: ask may not read credential config paths." };
      }
      if (
        toolName === "rg" &&
        ["pre", "hostnameBin", "--pre", "--hostname-bin"].some((key) =>
          Object.hasOwn(objectInput(event.input), key),
        )
      ) {
        return { block: true, reason: "Refused: ask may not execute rg helper commands." };
      }
      if (DIRECT_READ_TOOLS.has(toolName)) return undefined;
      if (toolName.startsWith("mcp__codebase_memory__")) {
        return codeIndexAllowed(event, projects)
          ? undefined
          : {
              block: true,
              reason: "Refused: ask may read only the current checkout's code index.",
            };
      }
      if (toolName.startsWith("mcp__")) {
        const tool = pi.getAllTools().find((candidate) => candidate.name === toolName);
        if (tool?.annotations?.readOnlyHint === true) return undefined;
      }
      return {
        block: true,
        reason: "Refused: ask is read-only; this tool is not available.",
      };
    } catch {
      return {
        block: true,
        reason: "Refused: ask could not judge this tool call.",
      };
    }
  });
}
