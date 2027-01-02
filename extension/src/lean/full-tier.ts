/**
 * Resolve the full tier without losing which commit supplied it.
 *
 * A caller's `--verify-full` fills a gap only when neither committed source does. The head gate reads
 * the committed fallback at the verified head; a base probe reads it at the base, never reusing the
 * head's command.
 */
import { isCallerCommand } from "../lean-caller-verify.ts";
import { toVerifyCmdInfra, verifyCmdAtHead } from "./verify-reads.ts";
import type { VerifyExec } from "./verify-types.ts";

export interface FullTierSources {
  /** A full tier stated by the project's config, not by the caller. */
  configuredFull?: string;
  /** A full tier supplied only through the caller's options. */
  callerFull?: string;
}

/** Separate a configured full tier from a caller-supplied one. */
export function fullTierSources(full: string | undefined): FullTierSources {
  const configFull = full?.trim() ? full : undefined;
  const callerFull =
    configFull !== undefined && isCallerCommand(configFull) ? configFull : undefined;
  return {
    configuredFull: configFull !== undefined && callerFull === undefined ? configFull : undefined,
    callerFull,
  };
}

/** Read a committed fallback at `at`, classifying git/read failures as infrastructure. */
export function readFallbackTier(
  exec: VerifyExec,
  wt: string,
  read?: (wt: string, head: string) => Promise<string | undefined>,
): (at: string) => Promise<string | undefined> {
  return async (at) =>
    (read === undefined ? verifyCmdAtHead(exec, wt, at) : read(wt, at)).catch((err: unknown) => {
      throw toVerifyCmdInfra(err);
    });
}

/** Resolve the head tier and the full value to put back into the tier list. */
export function resolveHeadFullTier(
  sources: FullTierSources,
  fallback: string | undefined,
): { full?: string; headFallback?: string; tierFull?: string } {
  const headFallback = fallback?.trim() ? fallback : undefined;
  return {
    full: sources.configuredFull ?? headFallback ?? sources.callerFull,
    headFallback,
    tierFull:
      sources.configuredFull ?? (headFallback === undefined ? sources.callerFull : undefined),
  };
}

/** Read the base fallback once, only when a red fallback tier needs its baseline. */
export function baseFullTierReader(
  sources: FullTierSources,
  read: (at: string) => Promise<string | undefined>,
  baseSha: string,
): () => Promise<string | undefined> {
  let fallback: string | undefined;
  let loaded = false;
  return async () => {
    if (!loaded) {
      fallback = await read(baseSha);
      loaded = true;
    }
    return resolveBaseFullTier(sources, fallback);
  };
}

/** Resolve the base tier independently of the head fallback. */
export function resolveBaseFullTier(
  sources: FullTierSources,
  fallback: string | undefined,
): string | undefined {
  return sources.configuredFull ?? (fallback?.trim() ? fallback : sources.callerFull);
}
