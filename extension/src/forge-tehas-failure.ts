/**
 * forge-tehas-failure — what a tehas-forge failure means to the caller.
 *
 * The native face signals a failure twice: by exit code (a summary) and by the
 * envelope's `error.kind`/`detail`/`message` (the answer — the CLI prints one
 * envelope on stdout on failure too, plus one line on stderr). This module
 * reads the envelope first and the code second, and flattens the pair into a
 * `TehasForgeError` whose MESSAGE the existing classifiers still recognise:
 * the head-pin sentence (`head commit mismatch` beside `--match-head-commit`)
 * for `conflict(head-moved)`, plain `not found` for a permanent miss, the
 * "write may have landed, read before retrying" sentence for exit 74, and a
 * named "not backed by this forge" refusal for exit 78 / `refused(unsupported)`
 * — so `run log` reporting 78 today needs no code change when a future release
 * backs it. A failing reply with no parsable envelope is `unread` naming the
 * one stderr line, never an empty or ok value (repo doctrine: silence is
 * never a pass).
 */

import { type TehasEnvelope, TehasForgeError, parseTehasEnvelope } from "./forge-mapping-tehas.ts";

interface ExecLike {
  stdout?: unknown;
  stderr?: unknown;
  code?: unknown;
}

/** Exit codes that name their own meaning without an envelope (§ error table). */
const SUMMARY_CODES: ReadonlySet<number> = new Set([4, 64, 69, 74, 75, 77, 78]);

function firstStderrLine(err: ExecLike): string {
  if (typeof err.stderr !== "string") return "";
  for (const line of err.stderr.split("\n")) {
    if (line.trim() !== "") return line.trim();
  }
  return "";
}

/**
 * A rejected exec becomes the refusal naming what happened. The envelope on
 * the failing reply's stdout is the answer (the native face prints one on
 * failure too); a failing reply without a parsable envelope keeps only its
 * summary exit code and the one stderr line, and is `unread` unless the code
 * names its own meaning — never collapsed into an empty success.
 */
export function tehasFailure(err: unknown, ctx: string): TehasForgeError {
  const e = (typeof err === "object" && err !== null ? err : {}) as ExecLike;
  const code = typeof e.code === "number" ? e.code : undefined;
  const stderrLine = firstStderrLine(e);
  let env: TehasEnvelope | undefined;
  if (typeof e.stdout === "string" && e.stdout.trim() !== "") {
    try {
      env = parseTehasEnvelope(e.stdout, ctx);
    } catch {
      env = undefined;
    }
  }
  if (env === undefined || env.ok) {
    // The envelope is the answer; the exit code is only the summary. With no
    // parsable envelope there is no kind to map — but the summary codes that
    // name a meaning on their own (signed-out, spent, forbidden, the two
    // unavailable halves, usage, unsupported) still decide the refusal, with
    // the one stderr line as its why. Every other exit (host-said-no 1,
    // unread 2, an inconsistent ok:true, a signal-killed run) is unread:
    // an exit code is never allowed to turn into an empty or ok value.
    if (code !== undefined && SUMMARY_CODES.has(code)) {
      return buildFailure(ctx, undefined, undefined, stderrLine, code);
    }
    const codeText = code === undefined ? "unknown exit" : `exit ${String(code)}`;
    return new TehasForgeError(
      "unread",
      `tehas-forge ${ctx}: unread — the reply carried no parsable envelope (${codeText})${stderrLine === "" ? "" : `: ${stderrLine}`}`,
      undefined,
      code,
    );
  }
  return buildFailure(
    ctx,
    env.error?.kind,
    env.error?.detail,
    env.error?.message ?? stderrLine,
    code,
  );
}

/** An envelope that answered `ok:false` (the exec resolved, the host said no). */
export function tehasEnvelopeFailure(
  env: TehasEnvelope,
  ctx: string,
  exitCode?: number,
): TehasForgeError {
  return buildFailure(ctx, env.error?.kind, env.error?.detail, env.error?.message ?? "", exitCode);
}

/**
 * Map `error.kind`/`detail` (primary) and the exit code (summary) onto the
 * messages the merge drivers' classifiers already recognise. The order is
 * fixed by meaning, not by table: the irreversible outcomes (78 unsupported,
 * 74 maybe-sent) answer before the generic kinds, because the code is the
 * stronger evidence exactly where the envelope's kind word is weakest.
 */
function buildFailure(
  ctx: string,
  kind: string | undefined,
  detail: string | undefined,
  why: string,
  code: number | undefined,
): TehasForgeError {
  const label = `tehas-forge ${ctx}`;
  const suffix = why !== "" ? ` — ${why}` : "";
  const K = kind ?? "";
  const D = detail ?? "";
  const d = D === "" ? undefined : D;
  if (code === 78 || (K === "refused" && D === "unsupported")) {
    return new TehasForgeError(
      "unsupported",
      `${label}: not backed by this forge — the host refused unsupported${suffix}`,
      d || "unsupported",
      code,
    );
  }
  if (code === 74) {
    return new TehasForgeError(
      "unavailable",
      `${label}: the write may have landed (unavailable, maybe sent) — read the forge back before retrying${suffix}`,
      d,
      code,
    );
  }
  if (code === 75 || K === "spent") {
    return new TehasForgeError(
      "spent",
      `${label}: rate-limited (spent) — retry after the time the host names${suffix}`,
      d,
      code,
    );
  }
  if (code === 69) {
    return new TehasForgeError(
      "unavailable",
      `${label}: unavailable, not sent — safe to retry${suffix}`,
      d,
      code,
    );
  }
  if (code === 4 || K === "signed-out") {
    return new TehasForgeError(
      "signed-out",
      `${label}: signed out — sign in to the tehas host and retry${suffix}`,
      d,
      code,
    );
  }
  if (code === 77 || K === "forbidden") {
    return new TehasForgeError(
      "forbidden",
      `${label}: forbidden — a read-only instance, a scope refusal, or another project${suffix}`,
      d,
      code,
    );
  }
  if (code === 64) {
    return new TehasForgeError(
      "usage",
      `${label}: usage bug (exit 64) — the CLI was asked with a bad flag${suffix}`,
      d,
      code,
    );
  }
  if (code === 2 || K === "unread") {
    return new TehasForgeError(
      "unread",
      `${label}: unread — the host's answer could not be read${D === "" ? "" : ` (${D})`} — never read as empty${suffix}`,
      d,
      code,
    );
  }
  if (K === "conflict" && D === "head-moved") {
    return new TehasForgeError(
      "conflict",
      `merge head pin refused: head commit mismatch — the host reported conflict(head-moved) against --match-head-commit${suffix}`,
      d,
      code,
    );
  }
  if (K === "not-found") {
    return new TehasForgeError("not-found", `not found: ${label}${suffix}`, d, code);
  }
  const resolved = K !== "" ? K : code === undefined ? "unread" : "unavailable";
  return new TehasForgeError(
    resolved,
    `${label}: ${resolved}${D === "" ? "" : `(${D})`}${suffix}`,
    d,
    code,
  );
}
