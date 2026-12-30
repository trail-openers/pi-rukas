/** Atomic sidecar metadata for a child transcript, written by the parent. */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { type BuildInfo, readBuildInfo } from "./build-info.ts";
import { currentDispatchContext } from "./dispatch-context.ts";
import type { SpawnOptions } from "./pi-event-shapes.ts";
import { transcriptSidecarPath } from "./runs-retention.ts";
import { traceWarn } from "./trace.ts";
import type { DispatchSpec } from "./types.ts";

export interface TranscriptSidecar {
  schema: 1;
  runId: string;
  role: string;
  tag: string | null;
  cwd: string;
  repoRoot: string;
  issues: number[];
  cycleId: string | null;
  build: BuildInfo;
  startedAt: string;
}

export type TranscriptSidecarInput = Omit<
  TranscriptSidecar,
  "schema" | "cwd" | "repoRoot" | "issues" | "tag" | "cycleId" | "build" | "startedAt"
> & {
  cwd?: string;
  repoRoot?: string;
  issues?: number[];
  tag?: string | null;
  cycleId?: string | null;
  build?: BuildInfo;
  startedAt?: string;
};

export { transcriptSidecarPath } from "./runs-retention.ts";

/** Build the parent-side metadata without asking the child to run git. */
export function transcriptMetadataFor(
  spec: DispatchSpec,
  opts: SpawnOptions,
  runId: string,
): TranscriptSidecarInput {
  const context = currentDispatchContext();
  const cwd = path.resolve(spec.cwd ?? process.cwd());
  const repoRoot = path.resolve(
    opts.repoRoot ?? context?.repoRoot ?? opts.writeFence?.repo ?? process.cwd(),
  );
  const issues = [...(opts.issues ?? context?.issues ?? [])];
  return {
    runId,
    role: spec.role,
    tag: opts.tag ?? spec.label ?? null,
    cwd,
    repoRoot,
    issues,
    cycleId: opts.cycleId !== undefined ? opts.cycleId : (context?.cycleId ?? null),
    build: readBuildInfo(),
    startedAt: new Date().toISOString(),
  };
}

/** Write temp + rename; a metadata failure is trace-only and never fails a spawn. */
export async function writeTranscriptSidecar(
  transcriptPath: string,
  input: TranscriptSidecarInput,
): Promise<boolean> {
  const destination = transcriptSidecarPath(transcriptPath);
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const sidecar: TranscriptSidecar = {
      ...input,
      schema: 1,
      tag: input.tag ?? null,
      cwd: input.cwd ?? process.cwd(),
      repoRoot: input.repoRoot ?? process.cwd(),
      cycleId: input.cycleId ?? null,
      issues: [...(input.issues ?? [])],
      build: input.build ?? readBuildInfo(),
      startedAt: input.startedAt ?? new Date().toISOString(),
    };
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(temporary, `${JSON.stringify(sidecar, null, 2)}\n`, "utf8");
    await fs.rename(temporary, destination);
    return true;
  } catch (err) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    try {
      traceWarn(`transcript sidecar write failed for ${destination}: ${(err as Error).message}`);
    } catch {
      // The dispatch must continue even if the diagnostic stream is unavailable.
    }
    return false;
  }
}
