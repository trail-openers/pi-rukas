import { readFileSync } from "node:fs";

/** A listed file's text, or "" when another test of the suite has removed it since it was listed. */
export function readIfThere(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return "";
    throw err;
  }
}
