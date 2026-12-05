/**
 * extension-dir — where the pi-rukas extension is installed, for every module that
 * names a file of its own install.
 *
 * This module is one level below the extension directory whether it runs from source
 * (`extension/src/`) or inlined into an ahead-of-time bundle (`extension/aot/`), so
 * one `..` from `import.meta.url` is right in both. A module in a nested directory
 * (`src/lean/`, `src/headless/`) imports these instead of walking up from its own
 * location, which a bundle moves. Bare `__dirname` is never used: a bundler replaces
 * it with the build machine's absolute path.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

export const EXTENSION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The TypeScript sources. Child extension paths name these; `aot` swaps them at spawn. */
export const SRC_DIR = path.join(EXTENSION_DIR, "src");
/** Where `bun run build:aot` writes the bundles. */
export const AOT_DIR = path.join(EXTENSION_DIR, "aot");
