import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Keep the evidence beside the fact's logs without making it part of the verdict. */
export function saveEvidence(dir: string | undefined, name: string, data: string | Buffer): void {
  if (dir === undefined) return;
  const root = path.resolve(dir);
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, name), data);
}
