/** Cut-finisher loss classification: intentional reverts and moves are not missing work. */
import { fields } from "./build-git.ts";

type Read = (argv: string[]) => Promise<string | undefined>;
type RequiredRead = (argv: string[]) => Promise<string>;

/** Paths whose current bytes differ from one saved or committed tree. */
export async function pathDifferences(
  requiredRead: RequiredRead,
  from: string,
  paths: readonly string[],
): Promise<Set<string>> {
  return new Set(
    fields(
      await requiredRead([
        "--literal-pathspecs",
        "diff",
        "--no-renames",
        "--name-only",
        "-z",
        from,
        "--",
        ...paths,
      ]),
    ),
  );
}

/**
 * Filter paths missing after a cut finisher. Undefined means a total worktree-only
 * revert whose index still holds the saved snapshot and which has no other work;
 * that is the child's answer, not damage to recover. A saved blob recreated at
 * another path is a move, not loss.
 */
export async function filterCutRevert(
  read: Read,
  requiredRead: RequiredRead,
  ref: string,
  saved: readonly string[],
  missingPaths: readonly string[],
  /** Every current path, so a new file cannot make a partial revert look total. */
  currentPaths: readonly string[],
): Promise<string[] | undefined> {
  const indexTree = await read(["write-tree"]);
  const savedTree = await read(["rev-parse", `${ref}^{tree}`]);
  const others = fields(await requiredRead(["ls-files", "--others", "--exclude-standard", "-z"]));
  const hasOtherWork = [...currentPaths, ...others].some((p) => !saved.includes(p));
  if (
    missingPaths.length === saved.length &&
    indexTree !== undefined &&
    indexTree === savedTree &&
    !hasOtherWork
  )
    return undefined;

  const moved = new Set<string>();
  for (const p of missingPaths) {
    const blob = await read(["rev-parse", "-q", "--verify", `${ref}:${p}`]);
    if (blob === undefined) continue;
    for (const other of others) {
      if ((await read(["hash-object", "--", other])) === blob) {
        moved.add(p);
        break;
      }
    }
  }
  return missingPaths.filter((p) => !moved.has(p));
}
