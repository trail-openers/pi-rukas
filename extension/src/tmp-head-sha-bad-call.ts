import { resolveRoundHeadSha } from "./lens-review-head-sha.ts";
const exec = (async () => ({ stdout: "", stderr: "" })) as never;
export const bad = resolveRoundHeadSha(
  { kind: "pending-rebase" },
  "/repo",
  undefined,
  exec,
);
