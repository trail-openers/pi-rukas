/**
 * lean-direct-attempts-tree — the bytes and paths an independent attempt can prove.
 *
 * Capture and laying are deliberately kept beside the attempt step's commit comparison: a cross-check
 * cell is meaningful only when the bytes laid there are the bytes captured from the session and the
 * bytes later compared with the commit. `readOneDescriptor` supplies the pinned, single-link read;
 * `entryAt` supplies the no-link path check.
 */
import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { entryAt } from "./lean/build-capture.ts";
import { type CaptureBudget, readOneDescriptor } from "./lean/specify-capture.ts";
import { recordWorktreeDeletion } from "./worktree-deletion-audit.ts";

/** One captured file. Only the executable bit is part of the commit contract. */
export type SnapshotEntry = { bytes: Buffer; exec: boolean };
export type AttemptSnapshot = Map<string, SnapshotEntry | null>;

/** A complete snapshot, or the first path that made it impossible to capture. */
export interface SnapshotRead {
  snapshot?: AttemptSnapshot;
  problem?: string;
}

/** Capture every changed path before another step can read or change the session's tree. */
export function readSnapshot(
  dir: string,
  paths: readonly string[],
  budget: CaptureBudget,
): SnapshotRead {
  const out: AttemptSnapshot = new Map();
  try {
    for (const rel of paths) {
      const entry = entryAt(dir, rel);
      if (entry.kind === "other") return { problem: `${rel} ${entry.why}` };
      if (entry.kind === "absent") {
        out.set(rel, null);
        continue;
      }
      if (budget.stopped) return { problem: `${rel}: ${budget.why}` };
      const one = readOneDescriptor(path.join(dir, rel), { empty: true });
      if ("why" in one) return { problem: `${rel} ${one.why}` };
      if (!budget.admit(one.bytes.length)) return { problem: `${rel}: ${budget.why}` };
      out.set(rel, { bytes: one.bytes, exec: one.exec });
    }
  } catch (err) {
    return {
      problem: `could not capture attempt paths: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return { snapshot: out };
}

function codeOf(err: unknown): string | undefined {
  return (err as { code?: string }).code;
}

function relativeTarget(root: string, rel: string): string {
  if (path.isAbsolute(rel) || rel.split(/[\\/]/).includes(".."))
    throw new Error(`attempt path is outside the tree: ${rel}`);
  const to = path.resolve(root, rel);
  if (to === root || !to.startsWith(`${root}${path.sep}`))
    throw new Error(`attempt path is outside the tree: ${rel}`);
  return to;
}

/** Check existing ancestors without following a link. Missing ancestors are created one at a time. */
function parents(root: string, to: string, create: boolean): void {
  const parent = path.dirname(to);
  const relative = path.relative(root, parent);
  if (relative === "") return;
  const segments = relative.split(path.sep);
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(current);
    } catch (err) {
      if (codeOf(err) !== "ENOENT") throw err;
      if (!create) return;
      mkdirSync(current);
      st = lstatSync(current);
      if (st.isSymbolicLink() || !st.isDirectory())
        throw new Error(`attempt path has a linked ancestor: ${current}`);
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory())
      throw new Error(`attempt path has a non-directory or linked ancestor: ${current}`);
  }
}

/** Put captured `paths` in `dst`, or remove them where the snapshot says `null`. */
export function lay(
  snapshot: ReadonlyMap<string, SnapshotEntry | null>,
  dst: string,
  paths: readonly string[],
): void {
  const requested = path.resolve(dst);
  if (lstatSync(requested).isSymbolicLink())
    throw new Error(`attempt destination is a symbolic link: ${requested}`);
  const root = realpathSync(requested);
  const parent = path.dirname(requested);
  const repoRoot = path.basename(parent) === ".worktrees" ? path.dirname(parent) : undefined;
  const targets = paths.map((rel) => {
    if (!snapshot.has(rel)) throw new Error(`attempt path was not captured: ${rel}`);
    return { rel, to: relativeTarget(root, rel) };
  });
  // Preflight every existing ancestor before the first mkdir. The second pass checks again after
  // each creation, so a missing directory can never hide a link from the first pass.
  for (const { to } of targets) parents(root, to, false);
  for (const { rel, to } of targets) {
    parents(root, to, true);
    recordWorktreeDeletion({
      repoRoot,
      role: "driver",
      command: "lean-direct-attempts-tree.ts",
      target: to,
      verdict: "allowed",
    });
    rmSync(to, { recursive: true, force: true });
    const one = snapshot.get(rel);
    if (one === null || one === undefined) continue;
    writeFileSync(to, one.bytes);
    chmodSync(to, one.exec ? 0o755 : 0o644);
  }
}

/** Lay a whole other attempt first, then overlay the tests being checked. */
export function layCell(
  dst: string,
  tests: { snapshot: AttemptSnapshot; tests: readonly string[] },
  change?: {
    snapshot: AttemptSnapshot;
    other: readonly string[];
    tests: readonly string[];
  },
): void {
  if (change !== undefined) lay(change.snapshot, dst, [...change.other, ...change.tests]);
  lay(tests.snapshot, dst, tests.tests);
}

/** Paths whose committed presence, bytes or executable bit differ from the pick's snapshot. */
export function differingPaths(
  wt: string,
  wanted: readonly string[],
  kept: readonly string[],
  snapshot: ReadonlyMap<string, SnapshotEntry | null>,
): string[] {
  const wantedSet = new Set(wanted);
  const keptSet = new Set(kept);
  const differs: string[] = [];
  for (const rel of new Set([...wanted, ...kept])) {
    let same = wantedSet.has(rel) && keptSet.has(rel) && snapshot.has(rel);
    const expected = snapshot.get(rel);
    if (same) {
      const actual = entryAt(wt, rel);
      if (expected === null) same = actual.kind === "absent";
      else if (expected === undefined || actual.kind !== "file") same = false;
      else {
        const one = readOneDescriptor(path.join(wt, rel), { empty: true });
        same = !("why" in one) && one.bytes.equals(expected.bytes) && one.exec === expected.exec;
      }
    }
    if (!same) differs.push(rel);
  }
  return differs;
}
