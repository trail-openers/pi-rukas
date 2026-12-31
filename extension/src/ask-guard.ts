/**
 * The ask child's read-only boundary.
 *
 * Ask is an outside-caller-controlled question over a checkout.  The explore
 * role's bash and codemode tools are therefore not enough: a command-text
 * fence cannot prove that a shell, git subcommand, global config write or
 * remote push is safe.  Ask children have those execution tools removed at
 * spawn time, and this companion guard is a second, fail-closed boundary for
 * every mode.  Filesystem tools may read only the checkout; the code index
 * and the read-only forge_read tool remain available.
 */
import { realpathSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Set by the ask spawn; its presence arms this guard in the child. */
export const ASK_ROOT_ENV = "PI_ENSEMBLE_ASK_ROOT";

export const ASK_EXCLUDED_TOOLS = ["bash", "powershell", "codemode", "task", "todowrite"] as const;

const BLOCKED_TOOLS = new Set([...ASK_EXCLUDED_TOOLS, "write", "edit", "multiedit"]);
const FS_TOOLS = new Set(["read", "rg", "list", "grep", "find", "ls"]);
const READ_TOOLS = new Set([
  "read",
  "rg",
  "list",
  "grep",
  "find",
  "ls",
  "forge_read",
  "ctx7",
  "webfetch",
  "websearch",
]);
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
  "mcp__codebase_memory__get_graph_schema",
  "mcp__codebase_memory__compare_graphs",
  "mcp__codebase_memory__list_projects",
  "mcp__codebase_memory__index_status",
]);
const PATH_KEYS = new Set(["path", "file_path", "filepath", "dir", "cwd", "target"]);

export interface AskToolRefusal {
  block: true;
  reason: string;
}

function refusal(reason: string): AskToolRefusal {
  return { block: true, reason: `Refused: ${reason}` };
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
}

function realPath(candidate: string): string | undefined {
  try {
    return realpathSync(candidate);
  } catch {
    // A missing final component is not a readable secret.  Resolve its parent
    // so a symlinked parent still cannot make an outside path look local.
    try {
      return path.join(realpathSync(path.dirname(candidate)), path.basename(candidate));
    } catch {
      return undefined;
    }
  }
}

function resolveReadPath(raw: string, cwd: string): string | undefined {
  let value = raw.trim();
  if (value.startsWith("@")) value = value.slice(1);
  // Home and absolute paths are not part of the question's checkout.  In
  // particular, never let a redirected HOME make a credential path look safe.
  if (value === "" || value.startsWith("~") || value.includes("\0")) return undefined;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value)) return undefined;
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(cwd, value);
}

/**
 * Judge one child tool call.  Undefined means allowed; a refusal always fails
 * closed when an ask filesystem path cannot be resolved.
 */
export function askToolVerdict(
  toolName: string,
  input: unknown,
  repoRoot: string,
  cwd: string = repoRoot,
): AskToolRefusal | undefined {
  if (BLOCKED_TOOLS.has(toolName)) {
    return refusal("ask children have no shell, codemode or file-writing tools");
  }
  if (toolName.startsWith("mcp__codebase_memory__")) {
    return CODE_INDEX_READ_TOOLS.has(toolName)
      ? undefined
      : refusal("ask children may use only read-only code-index tools");
  }
  if (!READ_TOOLS.has(toolName)) {
    return refusal("that tool is not available to an ask child");
  }
  if (!FS_TOOLS.has(toolName)) return undefined;
  if (typeof input !== "object" || input === null) {
    return refusal("the filesystem call has no readable path arguments");
  }
  const args = input as Record<string, unknown>;
  const paths = Object.entries(args)
    .filter(([key]) => PATH_KEYS.has(key))
    .map(([, value]) => value);
  if (toolName === "read" && paths.length === 0) {
    return refusal("ask reads must name a file inside the checkout");
  }
  const root = realPath(path.resolve(repoRoot));
  if (root === undefined) return refusal("the ask checkout root cannot be resolved");
  for (const value of paths) {
    if (typeof value !== "string") {
      return refusal("an ask filesystem path is not a string");
    }
    const candidate = resolveReadPath(value, cwd);
    const resolved = candidate === undefined ? undefined : realPath(candidate);
    if (candidate === undefined || resolved === undefined || !inside(root, resolved)) {
      return refusal("ask filesystem reads are confined to the checkout");
    }
  }
  return undefined;
}

/** Register the ask boundary in the mode-independent child companion. */
export function registerAskGuard(
  pi: ExtensionAPI,
  deps: { env?: NodeJS.ProcessEnv; root?: string; cwd?: string } = {},
): void {
  const env = deps.env ?? process.env;
  const root = deps.root ?? env[ASK_ROOT_ENV];
  if (root === undefined || root === "") return;
  const cwd = deps.cwd ?? process.cwd();
  pi.on("tool_call", async (event) => {
    try {
      return askToolVerdict(event.toolName, event.input, root, cwd);
    } catch (err) {
      return refusal(`the ask boundary could not judge this call: ${(err as Error).message}`);
    }
  });
}
