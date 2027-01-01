/**
 * forge-read-broker — the parent-side socket server that answers a helper
 * child's `forge_read` calls (#2160).
 *
 * Shape (the sibling of permission-broker.ts, and deliberately the same
 * mechanism):
 *
 *   parent Pi process                          child Pi process
 *   ─────────────────                          ──────────────────
 *   pi-rukas (parent mode)                     child-guards companion /
 *     - forge-read-broker (this file)            pi-rukas subagent mode
 *       listens on PI_ENSEMBLE_FORGE_READ_SOCKET   - forge_read tool forwards
 *                                                    one JSON-line request,
 *                                                    proved by a per-child secret
 *
 * The socket answers CONTENT with the parent's credential, so the NAME of the
 * socket is the whole trust question, and a name is not proof: whoever the child
 * was told to dial may be a stranger. That is why the request and the reply are
 * both proved with the per-child secret the spawn layer minted alongside this
 * socket (`forge-read-auth.ts`): the child's line carries a fresh nonce plus
 * `HMAC(secret, nonce + line)`, the broker refuses a line it cannot verify
 * BEFORE running any read, and the reply carries `HMAC(secret, nonce + reply)`
 * over the whole serialised line so neither the bytes nor the verdict can be
 * edited in transit. A child that cannot verify its broker gets a named refusal,
 * never data — the same shape as every other refusal here.
 *
 * The child holds no forge credential (`child-forge-env.ts` deleted them), so
 * the read has to run where the credential is: here, through
 * `createForge(detectForge(cwd))` with the PARENT's login. That is what makes
 * the reads authenticated and keeps them off the unauthenticated 60/hour limit.
 *
 * The parent's own `PI_ENSEMBLE_FORGE=none` stops that: `handleLine` asks
 * `forgeEnvIsOff` after the line has proved itself and answers the refusal, so an
 * operator who turned the forge off never has the parent shell `gh`/`glab` — or
 * `git config --get remote.*` — on a child's behalf. The socket still binds, so
 * the child still registers `forge_read` and still gets a reason it can read
 * rather than a tool that was never there. `PI_ENSEMBLE_FORGE_READ_OFF_GUARD=0`
 * puts the pre-fix behaviour back (`forge-read-off-switch.ts`).
 *
 * Served in EVERY permission mode, trust included: the socket is not a
 * permission gate (it answers reads, which every mode allows), and a trust
 * child would otherwise have a `forge_read` tool that always fails — the one
 * shape a gate must never take.
 *
 * The `cwd` is the bind-time directory by default, never a child-supplied
 * directory. A declared repository slug is resolved by the parent against the
 * session's known clones; the child never supplies a path. The parent decides
 * which repository `forge_read` reads.
 *
 * Two properties make the channel trustworthy, and both are about the NAME:
 *
 *   - the socket lives in a `mkdtempSync` directory of its own. A name built
 *     from caller input is a name someone else can occupy first, and this
 *     socket answers CONTENT, so a foreign daemon parked at the path the child
 *     was told to dial would answer the child's reads — the exact inversion of
 *     "the read runs where the credential is". `mkdtempSync` is unpredictable,
 *     collision-free (a `runId` is deliberately SHARED by every member of a
 *     parallel batch, so a derived name is not unique per child), and creates
 *     the directory 0700, so another uid cannot plant a listener there;
 *   - the bind is awaited before the path is handed out, and a failed bind
 *     rejects (`bindForgeReadSocket`). `server.listen` reports a bind failure
 *     on a later tick, so an error handler that only traces lets the caller
 *     publish a path that answers nothing. A stale path a child dials is worse
 *     than no path: it looks like a read.
 *
 * Those two bound who CAN own the name; the secret binds who the dialer is
 * TOLD it is. An inherited or stale env pair is the case: the child dials a
 * path its own parent never bound, and without the proof it would send its
 * reads to — and believe the answers of — whatever listener it found there.
 *
 * The server is bound ONLY when there is a child to hand the socket to, and its
 * `stop()` removes the whole temp tree — the socket and the child's
 * forge-config dir made inside it — when the child exits.
 *
 * A parsed line is never the request. `parseForgeReadRequest` rebuilds it field
 * by field, so the object the executor reads contains the fields the tool's
 * schema declares and nothing else — see `forge-read-tool.ts`.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { type Server, createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { detectForge } from "./forge-detect.ts";
import { forgeEnvIsOff } from "./forge-off.ts";
import { newForgeReadNonce, newForgeReadSecret, verifyForgeReadMac } from "./forge-read-auth.ts";
import { type ForgeReadExecuteOptions, executeForgeRead } from "./forge-read-execute.ts";
import { FORGE_READ_OFF_REASON, forgeReadOffGuardEnabled } from "./forge-read-off-switch.ts";
// #2160 — the proof half of the line (the spent-nonce ledger, the request's
// proof check, the reply's proof) is a module of its own (§12 cap): this file owns
// the socket and which read to run, that one owns what a line must carry to be
// believed, in either direction.
import { authenticateLine, createNonceLedger, writeResponse } from "./forge-read-proof.ts";
import { resolveForgeReadTarget } from "./forge-read-target.ts";
import {
  type ForgeReadRequest,
  type ForgeReadResponse,
  parseForgeReadRequest,
  validateForgeRead,
} from "./forge-read-tool.ts";
import type { ForgeExecFn } from "./forge-types.ts";
import { trace, traceWarn } from "./trace.ts";
import { recordDriverWorktreeCleanup } from "./worktree-deletion-audit.ts";

/**
 * How the parent resolves and runs one validated read.
 *
 * The whole read half, detection included, so a test can observe exactly what
 * the broker hands downstream without a repository to resolve. The three
 * arguments are the values the broker's own plan owns — the repo root it chose,
 * the rebuilt request, and the options bag it built — which is what makes
 * passing them to a stand-in a check on the broker rather than on the forge.
 * `runForgeRead` is the production implementation and callers leave this out.
 */
export type RunForgeRead = (
  cwd: string,
  req: ForgeReadRequest,
  opts: ForgeReadExecuteOptions,
) => Promise<string>;

/**
 * What the broker may be asked to run a read through.
 *
 * `runRead` replaces the whole read half and exists for the offline suites.
 * `execFn` does NOT: it is the executor the PRODUCTION read uses, so a test can
 * watch what the parent actually issued. That distinction is the whole point of
 * the `none` case — a gate that injects `runRead` never reaches `detectForge` and
 * proves nothing about commands, while one that injects only `execFn` sees every
 * `gh`/`glab` AND every `git config --get remote.*` the read path made.
 */
export interface ForgeReadBrokerOptions {
  timeoutMs?: number;
  runRead?: RunForgeRead;
  execFn?: ForgeExecFn;
  secret?: string;
  /** Parent session directory used to resolve an optional repository slug. */
  sessionRepoRoot?: string;
  /** Parent-owned resolution seam for offline broker boundary tests. */
  resolveTarget?: typeof resolveForgeReadTarget;
}

/** Resolve the forge the parent reads from and run one read through it. */
const runForgeRead = (
  cwd: string,
  req: ForgeReadRequest,
  opts: ForgeReadExecuteOptions,
  execFn?: ForgeExecFn,
) =>
  detectForge(cwd, {
    allowProbe: false,
    execTimeoutMs: opts.timeoutMs,
    ...(execFn === undefined ? {} : { execFn: execFn as never }),
  }).then((det) =>
    executeForgeRead(det, cwd, req, {
      ...opts,
      ...(execFn === undefined ? {} : { execFn }),
    }),
  );

export interface ForgeReadBrokerHandle {
  /** The temp dir the socket lives in, created 0700 by `mkdtempSync`. */
  dir: string;
  /** The path the parent actually bound — the only path the child may dial. */
  socketPath: string;
  /**
   * The secret the child must prove knowledge of, the other half of the pair
   * the spawn layer hands down. Never logged; never on the wire.
   */
  secret: string;
  /**
   * Close the server and remove the socket dir. `extra` removes one further
   * path the caller made (the child's forge-config dir when it did NOT share
   * this tree). Idempotent, never throws.
   */
  stop(extra?: string): void;
}

/**
 * How long a connection may stay silent before the parent drops it. Comfortably
 * above the child's own request timeout, so a connection is only ever reaped for
 * having sent nothing at all, never for waiting on a read being served.
 */
const CONNECTION_IDLE_MS = 90_000;

/**
 * The ceiling on one request line. A read request is a verb and a handful of
 * short fields; anything past this is not a request, and buffering it is work
 * done on the parent's memory for a child that will never be answered.
 */
const MAX_LINE_BYTES = 64 * 1024;

/**
 * Bind the parent's forge-read server and resolve ONLY once it is genuinely
 * listening. Every failure — the `mkdtemp` that makes the name AND the
 * `listen` that fills it — rejects, so a caller that hands `socketPath` to a
 * child cannot name a socket nobody serves, and a dispatch is never failed by
 * a temp root it cannot write (`spawn-permission.ts` turns a rejection into
 * `forge.socketPath === undefined`). The fail-closed shape is no socket at all.
 *
 * The socket lives in its own `mkdtemp` directory rather than a name derived
 * from the caller's `runId` + role: that pair is deliberately NOT unique (one
 * `runId` covers a whole parallel batch) and a predictable name in a shared
 * temp root is a name another process can be listening on already. This socket
 * answers CONTENT, so a leftover listener would answer this child's reads.
 *
 * The bind is `exclusive: true` so a socket file at the path is a refusal rather
 * than a silent unlink — unlinking someone else's socket and answering on its
 * name is precisely the takeover this avoids.
 */
export function bindForgeReadSocket(
  cwd: string,
  opts: ForgeReadBrokerOptions = {},
): Promise<ForgeReadBrokerHandle> {
  // One key per broker, minted here (or supplied by the spawn layer, which owns
  // the child and the teardown). A caller-supplied key must be the shape this
  // module mints: a broker that verified against a short, empty or non-hex key
  // would be a broker anyone could prove itself to, so a malformed one is a bind
  // failure — which `spawn-permission.ts` already turns into "no socket at all".
  const secret = opts.secret ?? newForgeReadSecret();
  if (!/^[0-9a-f]{64}$/.test(secret)) {
    return Promise.reject(new Error("forge-read-broker: broker secret is malformed"));
  }
  let dir: string;
  try {
    dir = mkdtempSync(path.join(os.tmpdir(), "pi-rukas-forge-read-"));
  } catch (err) {
    // An unwritable temp root is a bind failure like any other: reject, and the
    // plan carries no socket. Throwing out of here would fail the dispatch.
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
  const socketPath = path.join(dir, "broker.sock");
  // One ledger per broker, with the same lifetime as the key it authenticates
  // against: a nonce served for this child is spent for this child, and a fresh
  // dispatch starts clean.
  const nonces = createNonceLedger();
  // Lines on one connection are served in order, one at a time. Each line ends
  // in a credentialed command in the PARENT, so a handler fired without awaiting
  // it lets the number of commands running at once be whatever the child decided
  // to write — and the child is the party with no credential, so it is not the
  // party that chooses the parent's concurrency. This is how permission-broker.ts
  // serves its verdicts, for the same reason.
  let chain: Promise<void> = Promise.resolve();
  const server: Server = createServer((conn) => {
    let buffer = "";
    // An idle connection is one that sent a partial line and will send no more:
    // the client writes its whole request on `connect`, so anything still silent
    // past the bound is a stuck child, and it would otherwise hold a server-side
    // socket for the child's whole life. The bound sits above the child's own
    // request timeout, so a connection is never reaped for waiting on a read that
    // is being served.
    conn.setTimeout(CONNECTION_IDLE_MS, () => conn.destroy());
    conn.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      // The request line has a ceiling. A reader that only acts on newlines will
      // happily buffer whatever a stuck or hostile child keeps sending, and the
      // child is the only dialer, so this is work done on the parent's memory for
      // a request that will never be answered.
      if (buffer.length > MAX_LINE_BYTES) {
        trace("forge-read-broker: request line passed its ceiling — connection dropped");
        conn.destroy();
        return;
      }
      let nl = buffer.indexOf("\n");
      while (nl >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf("\n");
        // `handleLine` never rejects (every failure path writes a refusal), so
        // the chain cannot stall; the catch is the belt for a defect in it rather
        // than a handler for an expected error.
        chain = chain
          .then(() => handleLine(line, conn, cwd, opts, secret, nonces))
          .catch((err: unknown) => {
            trace(`forge-read-broker: line handler threw: ${(err as Error).message}`);
          });
      }
    });
    conn.on("error", (err) => {
      trace(`forge-read-broker: connection error: ${err.message}`);
    });
  });
  return new Promise<ForgeReadBrokerHandle>((resolve, reject) => {
    const fail = (err: Error): void => {
      try {
        server.close();
      } catch {
        /* never opened */
      }
      // Nothing was bound, so the temp dir is ours to remove — the caller never
      // learns a path it did not pay for.
      removeSocketDir(dir);
      reject(err);
    };
    server.once("error", fail);
    server.once("listening", () => {
      trace(`forge-read-broker: listening on ${socketPath} (cwd=${cwd})`);
      let stopped = false;
      resolve({
        dir,
        socketPath,
        secret,
        stop(extra?: string): void {
          if (stopped) return;
          stopped = true;
          try {
            server.close();
          } catch {
            /* already closed */
          }
          // The tree holds the socket AND the child's forge-config dir, which
          // `spawn-permission.ts` made inside it: one teardown removes both, and
          // no `pi-rukas-forge-*` leftover outlives the child.
          removeSocketDir(dir);
          if (extra) removeSocketDir(extra);
          trace(`forge-read-broker: stopped, socket ${socketPath} removed`);
        },
      });
    });
    server.listen({ path: socketPath, exclusive: true }, () => {
      /* `listening` is the single success signal — see the promise above. */
    });
  });
}

/** Remove the broker's temp dir. Best-effort: a leftover dir is a temp leak, not a wrong answer. */
function removeSocketDir(dir: string): void {
  try {
    recordDriverWorktreeCleanup({ command: "forge-read-broker.ts", target: dir });
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* the temp root is another process's to empty */
  }
}

/**
 * Answer one request line. Every failure path writes a refusal rather than
 * throwing back at the child — a child that hangs waiting for a verdict is
 * worse off than one that gets an error it can read.
 */
async function handleLine(
  line: string,
  conn: { write(data: string): boolean },
  cwd: string,
  opts: ForgeReadBrokerOptions,
  secret: string,
  nonces: { serve(nonce: string): boolean },
): Promise<void> {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  // Authentication comes FIRST, before the verb is read and long before any
  // credentialed command could run: the request is a claim of identity, and a
  // claim this broker cannot verify is not a request at all. Its failure is a
  // PLAIN refusal — an unverified caller is answered nothing, not even a
  // mac-bearing line, because a mac on a refusal would teach a stranger what a
  // valid proof looks like. Only a request that proved itself gets proved
  // answers; the replies below all carry one fresh nonce, generated here rather
  // than echoed from the request, so the proof binds a value the child chose.
  const authGate = authenticateLine(trimmed);
  if (authGate.reason !== undefined) {
    writeResponse(conn, { type: "forge-read-response", ok: false, reason: authGate.reason });
    return;
  }
  // Only the bytes the proof covered become a request: `signedRequest` is the
  // line as it arrived with its `auth` key removed — the exact bytes the child
  // signed — verified AGAINST this broker's key before a verb is read or a
  // command built. The request's own nonce travels back in the reply as `echo`,
  // so the answer's proof binds the request it answers — a reply captured from an
  // earlier call, or produced for another child, verifies under no nonce this
  // child holds.
  const requestNonce = authGate.nonce as string;
  const signedRequest = authGate.signedRequest as string;
  if (!verifyForgeReadMac(secret, requestNonce, signedRequest, authGate.auth)) {
    // One reason for a wrong proof and no detail about the key: the message may
    // reach a transcript, and nothing about the secret may.
    writeResponse(conn, {
      type: "forge-read-response",
      ok: false,
      reason: "forge_read: unauthenticated request",
    });
    return;
  }
  // The proof says who sent the line; it does not say the line is NEW. Consuming
  // the nonce is what makes a recorded request worth one read rather than a
  // permanent one, and it is claimed here — after the MAC and before the verb is
  // parsed — so a line that could not prove itself spends nothing, and a line
  // that proved itself cannot be served twice. Same reason for the refusal's
  // plainness as the gate above: this caller is not the child the pair belongs
  // to, so it is told a category and nothing else.
  if (!nonces.serve(requestNonce)) {
    writeResponse(conn, {
      type: "forge-read-response",
      ok: false,
      reason: "forge_read: request nonce was already served — replay refused",
    });
    return;
  }
  // The forge-off gate sits HERE — after the proof and after the nonce is spent,
  // never earlier. A refusal this far down is a proved (mac-bearing) answer, so it
  // tells only the child that earned its way past authentication that the forge is
  // off; a stranger probing the socket for that word gets the plain auth refusal
  // instead. The value is read from the PARENT's environment at request time, since
  // the child's env holds no such variable and the read runs here.
  if (forgeReadOffGuardEnabled() && forgeEnvIsOff()) {
    // Traced, not silent: a refusal the operator cannot see in the parent's log is
    // indistinguishable from a broker that never answered, and the helper child's
    // report then reads as a forge bug. `traceWarn`, not `trace` — a policy refusal
    // that changes an outcome is exactly what that primitive is for, and gating it on
    // `PI_ENSEMBLE_DEBUG` would hide it in every normal run. The reason text is the
    // same one the child sees, so the two halves of the contract name each other.
    traceWarn(`forge-read-broker: refused a proved read — ${FORGE_READ_OFF_REASON}`);
    writeResponse(
      conn,
      { type: "forge-read-response", ok: false, reason: FORGE_READ_OFF_REASON },
      secret,
      newForgeReadNonce(),
      requestNonce,
    );
    return;
  }
  const nonce = newForgeReadNonce();
  const req = parseForgeReadRequest(signedRequest);
  if (req === undefined) {
    writeResponse(
      conn,
      {
        type: "forge-read-response",
        ok: false,
        reason:
          'malformed request: expected one JSON line of the shape {"type":"forge-read-request","verb":"…"}',
      },
      secret,
      nonce,
      requestNonce,
    );
    return;
  }
  try {
    // The filter fields are checked here rather than left to the executor: this
    // is the seam that decides whether a parent-credentialed command runs at
    // all, and a child-supplied `state`/`sourceBranch` lands in that command
    // string. A refusal must therefore cost no exec, whatever stands in for the
    // read below.
    const reason = validateForgeRead(req);
    if (reason !== undefined) {
      writeResponse(
        conn,
        { type: "forge-read-response", ok: false, reason },
        secret,
        nonce,
        requestNonce,
      );
      return;
    }
    // `timeoutMs` is the ONLY thing taken from the broker's own options into the
    // executor's options bag, and it is named rather than spread: an options
    // object assembled from a request would carry whatever keys the child sent.
    const readCwd =
      req.repository === undefined
        ? cwd
        : await (opts.resolveTarget ?? resolveForgeReadTarget)(cwd, req.repository, {
            ...(opts.sessionRepoRoot === undefined
              ? {}
              : { sessionRepoRoot: opts.sessionRepoRoot }),
          });
    const output = await (opts.runRead ?? runForgeRead)(
      readCwd,
      req,
      { timeoutMs: opts.timeoutMs },
      opts.execFn,
    );
    writeResponse(
      conn,
      { type: "forge-read-response", ok: true, output },
      secret,
      nonce,
      requestNonce,
    );
  } catch (err) {
    writeResponse(
      conn,
      {
        type: "forge-read-response",
        ok: false,
        reason: (err as Error).message ?? "forge read failed",
      },
      secret,
      nonce,
      requestNonce,
    );
  }
}
