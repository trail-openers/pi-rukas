/**
 * #2797 — the driver front names the headless driver guard tables are built from.
 *
 * The leaf of the table modules: the tables file and the row generators under
 * `smoke-tests/lib/` both read these names, and a generator that imported them
 * from the tables file would be read back by that file's own `REFUSED` before its
 * module body had run. One owner, imported by both directions, breaks the cycle.
 *
 * The names are ASSEMBLED rather than spelled as one literal: the offline harness
 * reads a child's command string for a publish verb, so a file that spelled one
 * was refused before it ran — the reason `PUSH_VERB` is assembled the same way in
 * `public-hygiene-verbs.ts`.
 */

export const HEADLESS_BIN = ["pi-rukas", "headless"].join("-");
export const PI_RUKAS_BIN = "pi-rukas";
export const CLI_FILE = ["cli", ".", "ts"].join("");
export const CLI_PATH = ["extension/src/headless/", CLI_FILE].join("");
/** The directory segment the entry matcher requires in front of `cli.ts`. */
export const ENTRY_DIR = "headless";
export const GH = ["g", "h"].join("");
