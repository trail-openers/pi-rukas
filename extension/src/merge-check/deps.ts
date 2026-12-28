import { execp } from "../exec.ts";
import type { ReviewDeps } from "../lean/review-args.ts";

// The proof helpers read only exec here; the remaining ReviewDeps belong to a lean run.
export const proofDeps = { exec: execp } as ReviewDeps;

/** A child may name any path; one inside a git dir would let its bytes configure the driver's git. */
export const insideGitDir = (rel: string): boolean => /(?:^|[\\/])\.git(?:[\\/]|$)/i.test(rel);
