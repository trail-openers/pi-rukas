/** Post-exit, fail-open redaction for Pi's JSONL --session transcript. */

import { randomUUID } from "node:crypto";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { redactSecrets } from "./secret-patterns.ts";
import { trace, traceWarn } from "./trace.ts";

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Scrub one finished transcript without ever destroying the only copy.
 * Redaction is per JSONL line; a line that would become invalid JSON keeps its
 * original bytes. A clean or empty file is left untouched, and a failed write
 * or rename leaves the original in place while warning the operator.
 */
export async function scrubTranscript(transcriptPath: string): Promise<void> {
  let original: string;
  try {
    original = await fs.readFile(transcriptPath, "utf8");
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      trace(`transcript scrub skipped vanished file ${transcriptPath}`);
    } else {
      traceWarn(`transcript scrub could not read ${transcriptPath}: ${errorMessage(error)}`);
    }
    return;
  }
  if (original.length === 0) return;

  let kept = 0;
  let changed = false;
  let lines: string[];
  try {
    lines = original.split("\n").map((line) => {
      const redacted = redactSecrets(line);
      if (redacted.count === 0) return line;
      changed = true;
      try {
        JSON.parse(redacted.text);
        return redacted.text;
      } catch {
        kept++;
        return line;
      }
    });
  } catch (error) {
    traceWarn(`transcript scrub could not redact ${transcriptPath}: ${errorMessage(error)}`);
    return;
  }

  if (kept > 0) {
    traceWarn(
      `transcript scrub kept ${kept} line(s) whose redaction broke JSON: ${transcriptPath}`,
    );
  }
  const next = lines.join("\n");
  if (!changed || next === original) return;

  const directory = path.dirname(transcriptPath);
  const temporary = path.join(
    directory,
    `.${path.basename(transcriptPath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  let handle: FileHandle | undefined;
  let created = false;
  try {
    const mode = (await fs.stat(transcriptPath)).mode & 0o777;
    handle = await fs.open(temporary, "wx", mode);
    created = true;
    await handle.writeFile(next, "utf8");
    await handle.close();
    handle = undefined;
    await fs.rename(temporary, transcriptPath);
  } catch (error) {
    traceWarn(
      `transcript scrub could not replace ${transcriptPath}: ${errorMessage(error)}; original left in place`,
    );
  } finally {
    if (handle) await handle.close().catch(() => undefined);
    if (created) {
      try {
        await fs.rm(temporary, { force: true });
      } catch (error) {
        traceWarn(
          `transcript scrub could not remove temp file ${temporary}: ${errorMessage(error)}`,
        );
      }
    }
  }
}
