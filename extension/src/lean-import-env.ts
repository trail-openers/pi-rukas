/**
 * lean-import-env — python started in a tree imports the project from that tree.
 *
 * An editable install names the checkout it was made from, so python in a worktree or in a base checkout
 * would test that checkout's code instead. `PYTHONPATH` is read before any installed package.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const MARKERS = ["pyproject.toml", "setup.py", "setup.cfg", "pytest.ini", "conftest.py"];

/**
 * `PYTHONPATH` for a command started in `tree`: its `src`, itself, then the caller's non-empty value, byte for
 * byte (a relative or empty entry within it means the process's directory). Nothing for a tree without python.
 * Packaging files, pytest's root files, or a package at the root identify the project.
 * `src` goes first whenever it is a directory, so no root directory hides a package there.
 */
export function importEnv(
  tree: string,
  base: NodeJS.ProcessEnv = process.env,
): { PYTHONPATH?: string } {
  const src = path.resolve(tree, "src");
  const isDir = (dir: string) => statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  const isPackage = (name: string): boolean => existsSync(path.join(tree, name, "__init__.py"));
  const names = isDir(tree) ? readdirSync(tree) : [];
  if (!names.some((name) => MARKERS.includes(name) || isPackage(name))) return {};
  const first = isDir(src) ? [src] : [];
  const own = base.PYTHONPATH ? [base.PYTHONPATH] : [];
  return { PYTHONPATH: [...first, path.resolve(tree), ...own].join(path.delimiter) };
}
