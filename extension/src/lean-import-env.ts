/**
 * lean-import-env — python started in a tree imports the project from that tree.
 *
 * An editable install names the checkout it was made from, so python in a worktree or in a base checkout
 * would test that checkout's code instead. `PYTHONPATH` is read before any installed package.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { SpawnOptions } from "./pi-event-shapes.ts";

const MANIFESTS = ["pyproject.toml", "setup.py", "setup.cfg"];

/**
 * `PYTHONPATH` for a command started in `tree`: its `src`, itself, then the caller's own value, byte for byte
 * (a relative or empty entry in it means the process's directory). Nothing for a tree without python.
 * `src` goes first, so no root directory hides a package there. An existing `src` directory is included
 * even when it is itself a package: the tree's layout, not a stdlib-shadowing guess, decides the path.
 */
export function importEnv(
  tree: string,
  base: NodeJS.ProcessEnv = process.env,
): { PYTHONPATH?: string } {
  const src = path.resolve(tree, "src");
  const isDir = (dir: string) => statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  const isPackage = (name: string): boolean => existsSync(path.join(tree, name, "__init__.py"));
  const names = isDir(tree) ? readdirSync(tree) : [];
  if (!names.some((name) => MANIFESTS.includes(name) || isPackage(name))) return {};
  const first = isDir(src) ? [src] : [];
  const own = base.PYTHONPATH ? [base.PYTHONPATH] : [];
  return { PYTHONPATH: [...first, path.resolve(tree), ...own].join(path.delimiter) };
}

/** The tree whose Python project a child imports, or undefined when imports are disabled. */
export function importTreeFor(
  opts: Pick<SpawnOptions, "importsFromCwd" | "workCycleTrust" | "writeFence">,
  cwd: string,
): string | undefined {
  const imports = opts.importsFromCwd ?? opts.workCycleTrust !== undefined;
  // A nested child still tests the run's worktree, not a nested project. The
  // fence root names that worktree; cwd is only the fallback for unfenced children.
  return imports ? (opts.writeFence?.root ?? cwd) : undefined;
}
