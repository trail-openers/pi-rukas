/** Continuation prompt-file and safe temp-root selection. */

import { writeReaskPromptFile } from "./adversarial-verdict-reask-child.ts";
import { spawnTempRoot } from "./child-scratch.ts";
import { FIXER_ROLE } from "./lean/step-budget.ts";
import { ROLES, type RoleName } from "./roles.ts";
import type { WriteFence } from "./write-fence-contract.ts";
import { isInside, safeResolve } from "./write-fence-path.ts";

/** The fixer's system prompt, written the way `spawnSpecialist` does, so the resumed child is
 *  configured like the child it continues. The temp DIRECTORY travels with the file because the
 *  caller owns its removal. The role is not a parameter: the gate in `spawnDeveloperContinuationChild`
 *  admits exactly {@link FIXER_ROLE}, which is also what narrows the roster lookup below. */
export async function writeRolePromptFileFor(
  fence: WriteFence,
): Promise<{ dir: string; promptFile: string }> {
  const roleDef: (typeof ROLES)[RoleName] = ROLES[FIXER_ROLE];
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const systemPrompt = await fs.readFile(roleDef.promptFile, "utf8");
  const tmpRoot = spawnTempRoot();
  const protectedRoots = [fence.root, fence.repo, fence.scratch]
    .map((root) => safeResolve(root))
    .filter((root): root is string => root !== undefined);
  // A redirected TMPDIR inside a fenced root would put the new scratch in that
  // tree. Prefer a standard system temp root; the location guard is still the
  // final authority before the child starts.
  const root = path.parse(tmpRoot).root;
  const candidates = [tmpRoot, path.join(root, "tmp"), path.join(root, "var", "tmp")];
  const safeTmpRoot =
    candidates.find((candidate) => {
      const resolved = safeResolve(candidate);
      return (
        resolved !== undefined &&
        !protectedRoots.some((protectedRoot) => isInside(resolved, protectedRoot))
      );
    }) ?? tmpRoot;
  return writeReaskPromptFile(FIXER_ROLE, systemPrompt, safeTmpRoot, path.join);
}
