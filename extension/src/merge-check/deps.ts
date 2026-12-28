import { execp } from "../exec.ts";
import type { ReviewDeps } from "../lean/review-args.ts";

// The proof helpers read only exec here; the remaining ReviewDeps belong to a lean run.
export const proofDeps = { exec: execp } as ReviewDeps;
