/** Best-effort redaction of a finished Pi JSONL transcript. */

import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { redactSecrets } from "./secret-patterns.ts";
import { trace, traceWarn } from "./trace.ts";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failed(file: string, error: unknown): void {
  traceWarn(`transcript scrub failed for ${file}: ${errorText(error)}; original left in place`);
}

/**
 * Rewrite through a sibling temporary file. The original is never unlinked:
 * a read, write, close, or rename error therefore leaves it byte-identical.
 */
async function rewrite(file: string, output: string): Promise<void> {
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  let mayExist = false;
  try {
    const mode = (await fs.stat(file)).mode & 0o777;
    mayExist = true;
    await fs.writeFile(temporary, output, { encoding: "utf8", flag: "wx", mode });
    await fs.rename(temporary, file);
    mayExist = false;
  } catch (error) {
    failed(file, error);
  } finally {
    if (mayExist) {
      try {
        await fs.rm(temporary, { force: true });
      } catch (error) {
        traceWarn(
          `transcript scrub could not remove temporary file ${temporary}: ${errorText(error)}`,
        );
      }
    }
  }
}

/**
 * Scrub one finished transcript without changing its JSONL shape. A line whose
 * redaction would make it invalid JSON is retained and reported; an originally
 * invalid or otherwise unreadable transcript is left entirely untouched.
 */
export async function scrubTranscript(file: string): Promise<void> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      trace(`transcript scrub skipped missing file ${file}`);
    } else {
      failed(file, error);
    }
    return;
  }
  if (raw.length === 0) return;

  let output: string;
  let kept = 0;
  try {
    let changed = false;
    const lines = raw.split("\n").map((line) => {
      if (!line.trim()) return line;
      // Validate before changing anything: a malformed source is a scrub
      // failure, not a reason to rewrite only the other records.
      JSON.parse(line);
      const redacted = redactSecrets(line);
      if (redacted.count === 0) return line;
      try {
        JSON.parse(redacted.text);
      } catch {
        kept++;
        return line;
      }
      if (redacted.text !== line) changed = true;
      return redacted.text;
    });
    if (kept > 0) {
      traceWarn(
        `transcript scrub kept ${kept} line(s) whose redaction would break JSON in ${file}`,
      );
    }
    if (!changed) return;
    output = lines.join("\n");
  } catch (error) {
    failed(file, error instanceof SyntaxError ? new Error("invalid JSONL record") : error);
    return;
  }

  if (output !== raw) await rewrite(file, output);
}
