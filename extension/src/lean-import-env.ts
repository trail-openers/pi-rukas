/**
 * lean-import-env — Python started in a tree imports the project from that tree.
 *
 * An editable install names the checkout it was made from. Prefixing the tree's
 * import roots makes a worktree or base checkout win over that installation.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { SpawnOptions } from "./pi-event-shapes.ts";

const MANIFESTS = ["pyproject.toml", "setup.py", "setup.cfg"];

/**
 * PYTHONPATH for Python started in `tree`: its `src` directory when present,
 * the tree root, then the caller's value unchanged. A tree without a Python
 * manifest or top-level package is left alone.
 */
export function importEnv(
  tree: string,
  base: NodeJS.ProcessEnv = process.env,
): { PYTHONPATH?: string } {
  const isDir = (dir: string): boolean =>
    statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  const names = isDir(tree) ? readdirSync(tree) : [];
  const isPythonProject = names.some(
    (name) => MANIFESTS.includes(name) || existsSync(path.join(tree, name, "__init__.py")),
  );
  if (!isPythonProject) return {};
  const src = path.resolve(tree, "src");
  const roots = [...(isDir(src) ? [src] : []), path.resolve(tree)];
  const prefix = roots.join(path.delimiter);
  const inherited = base.PYTHONPATH;
  if (
    inherited !== undefined &&
    (inherited === prefix || inherited.startsWith(`${prefix}${path.delimiter}`))
  )
    return {};
  const own = inherited === undefined ? [] : [inherited];
  return { PYTHONPATH: [...roots, ...own].join(path.delimiter) };
}

/** The tree whose Python project a child imports, or undefined when imports are disabled. */
export function importTreeFor(
  opts: Pick<SpawnOptions, "importsFromCwd" | "workCycleTrust" | "writeFence">,
  cwd: string,
): string | undefined {
  const imports = opts.importsFromCwd ?? opts.workCycleTrust !== undefined;
  // A nested child still tests the run's worktree, not a nested project. If
  // cwd is outside the fence, it is the reviewed or otherwise separate tree
  // being run, so the write root must not redirect its imports.
  const fence = opts.writeFence;
  const rel =
    fence === undefined ? undefined : path.relative(path.resolve(fence.root), path.resolve(cwd));
  const nested =
    rel !== undefined &&
    (rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)));
  return imports ? (nested && fence !== undefined ? fence.root : cwd) : undefined;
}
