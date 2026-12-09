#!/usr/bin/env bun
/**
 * #2940 fix wave (A1) — a create is retried ONLY when the reply is a size-shaped
 * refusal page.
 *
 * The criteria say the same thing the report says: only a CLASSIFIED size-shaped
 * 403/413 is retried, never a generic or auth error. The round-1 classifier read
 * stderr against a vocabulary list, so `glab: 401 Unauthorized` on stderr with an
 * empty stdout classified as `html-refusal` and the filing made TWO creates — a
 * duplicate-issue path, because a 401 says nothing about the size of our bytes and
 * the first create may have landed.
 *
 * The rule this file pins: a refusal is size-shaped only when the reply is an HTML
 * DOCUMENT that names 403 or 413 as a number (or is the empty-body 403/413 shape).
 * 401 is never size-shaped, and a bare vocabulary match is never a page.
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Forge } from "../src/forge.ts";
import { classifyForgeRejection, retryableRefusal } from "../src/forge-refusal-classify.ts";
import { fileIssue } from "../src/plan-filing.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

/** An executor-shaped rejection: the CLI wrote `stderr`/`stdout` and exited `code`. */
function rejection(opts: { stdout?: string; stderr?: string; code?: number; message?: string }) {
  const e = new Error(opts.message ?? "Command failed") as Error & {
    stdout?: string;
    stderr?: string;
    code?: number;
  };
  e.stdout = opts.stdout ?? "";
  e.stderr = opts.stderr ?? "";
  e.code = opts.code ?? 1;
  return e;
}

/** A proxy page naming `status`. */
function page(status: number, words: string): string {
  return `<!DOCTYPE html><html><head><title>${String(status)} ${words}</title></head><body><h1>${words}</h1><p>${String(status)}</p></body></html>`;
}

const repo = await mkdtemp(`${tmpdir()}/plan-2940-size-`);
const bigBody = `## Context & motivation\n\n${"m".repeat(20000)}\n\n## Acceptance criteria\n\n${"- one criterion in enough words\n".repeat(60)}`;

/** A forge whose creates all fail with `error`; records every body it was given. */
function forgeRejecting(error: unknown): { forge: Forge; created: string[] } {
  const created: string[] = [];
  const forge = {
    issueCreate: (_t: string, body: string) => {
      created.push(body);
      return Promise.reject(error);
    },
    issueComment: () => Promise.resolve("https://github.com/t/t/issues/1#note_1"),
  } as unknown as Forge;
  return { forge, created };
}

const resolver = (forge: Forge) => () => Promise.resolve(forge);

// ------------------------------------------------- the classifier, row by row

{
  const r = classifyForgeRejection(rejection({ stderr: "glab: 401 Unauthorized", code: 1 }), 9000);
  assert(
    r.kind === "create-error",
    `an auth refusal on stderr is a create error, not a size refusal (got ${r.kind})`,
  );
  assert(retryableRefusal(r) === false, "an auth refusal is NEVER retried");
}

{
  // A 429/500/502/503 page is a real HTML document and still not a size refusal:
  // none of those says anything about the size of the body we sent.
  for (const status of [429, 500, 502, 503]) {
    const r = classifyForgeRejection(rejection({ stdout: page(status, "Gateway") }), 9000);
    assert(
      r.kind === "create-error" && retryableRefusal(r) === false,
      `an HTML ${String(status)} page is not size-shaped (got ${r.kind})`,
    );
  }
}

{
  // A page that carries a vocabulary word but no size status is not size-shaped
  // either: the words are what a refusal page always says, and prove nothing.
  const r = classifyForgeRejection(rejection({ stdout: page(403, "Forbidden") }), 9000);
  assert(r.kind === "html-refusal", "an HTML page naming 403 as a number IS size-shaped");
  assert(retryableRefusal(r) === true, "and it is the one shape we retry");
  assert(r.httpStatus === "403", `the 403 is carried (got ${String(r.httpStatus)})`);
}

{
  const r = classifyForgeRejection(rejection({ stdout: page(413, "Request Entity Too Large") }), 9000);
  assert(r.kind === "html-refusal", "an HTML page naming 413 IS size-shaped");
  assert(r.httpStatus === "413", `the 413 is carried (got ${String(r.httpStatus)})`);
}

{
  // The empty-body 403: the shape a proxy that drops an over-large request leaves.
  const r = classifyForgeRejection(rejection({ message: "" }), 4200);
  assert(r.kind === "html-refusal", "an empty reply is the size-refusal shape");
  assert(retryableRefusal(r) === true, "and it is retried once");
  assert(r.statusUnreadable === true, "an empty reply has no status to read");
}

{
  // A 403 the CLI states only in prose, on a reply that carried no page, is not a
  // page naming its status: the digits are the CLI's complaint, not the transport's.
  const r = classifyForgeRejection(rejection({ message: "gh: HTTP 403 (rate limit exceeded)" }), 100);
  assert(r.kind === "create-error", `CLI prose naming 403 is not a page (got ${r.kind})`);
  assert(retryableRefusal(r) === false, "and it is never retried");
}

{
  // A bare vocabulary match is never a page — the old REFUSAL_WORDS arm matched
  // these and retried them.
  for (const words of ["payload", "gateway", "request entity", "forbidden"]) {
    const r = classifyForgeRejection(rejection({ stderr: `glab: ${words}` }), 100);
    assert(
      r.kind === "create-error" && retryableRefusal(r) === false,
      `the bare word "${words}" on stderr alone is not a page`,
    );
  }
}

{
  const generic = new Error("gh: something went wrong");
  const r = classifyForgeRejection(generic, 10);
  assert(r.kind === "create-error", "a generic Error is a create error");
  assert(retryableRefusal(r) === false, "a generic Error is never retried");
}

{
  // A blank-message Error carrying Node's own "Command failed:" banner is the
  // shape `promisify(exec)` throws for a CLI that printed nothing. It is silence,
  // and silence is the size-refusal shape (the Node banner is framing, not content).
  const r = classifyForgeRejection(rejection({ message: "Command failed: glab issue create" }), 300);
  assert(r.kind === "html-refusal", `a blank reply behind a Node banner is silence (got ${r.kind})`);
  assert(r.detail.includes("empty body"), `the detail says so (${r.detail})`);
}

// ------------------------------------------- the filing: one create, or two

{
  // The load-bearing row: the 401 stderr reply the attack round reproduced.
  const { forge, created } = forgeRejecting(rejection({ stderr: "glab: 401 Unauthorized", code: 1 }));
  const r = await fileIssue(repo, "Auth refusal", bigBody, resolver(forge));
  assert(
    created.length === 1,
    `a 401 on stderr made exactly ONE create (${created.length}) — a second could file a duplicate`,
  );
  assert(
    r.failure?.reason === "create-error",
    `the 401 reports create-error (got ${String(r.failure?.reason)})`,
  );
  assert(r.url === undefined, "the 401 filed nothing");
}

{
  for (const status of [429, 500, 502, 503]) {
    const { forge, created } = forgeRejecting(rejection({ stdout: page(status, "Gateway") }));
    await fileIssue(repo, `Page ${String(status)}`, bigBody, resolver(forge));
    assert(
      created.length === 1,
      `an HTML ${String(status)} page made exactly ONE create (${created.length})`,
    );
  }
}

{
  const { forge, created } = forgeRejecting(rejection({ stdout: page(403, "Forbidden") }));
  const r = await fileIssue(repo, "Page 403", bigBody, resolver(forge));
  assert(created.length === 2, `an HTML 403 page was retried once (${created.length})`);
  assert(
    Buffer.byteLength(created[1] ?? "") <= 4000,
    `the retry's description is within the byte budget (${String(Buffer.byteLength(created[1] ?? ""))})`,
  );
  assert(
    (created[1] ?? "").includes("## Context & motivation") === false,
    "the retry dropped the scope section the refused description carried",
  );
  assert(
    r.failure?.reason === "create-refused",
    `the repeated 403 reports create-refused (got ${String(r.failure?.reason)})`,
  );
  assert(r.url === undefined, "a refused 403 filing filed nothing");
}

{
  const { forge, created } = forgeRejecting(rejection({ stdout: page(413, "Request Entity Too Large") }));
  await fileIssue(repo, "Page 413", bigBody, resolver(forge));
  assert(created.length === 2, `an HTML 413 page was retried once (${created.length})`);
}

{
  const { forge, created } = forgeRejecting(rejection({ message: "" }));
  await fileIssue(repo, "Empty 403", bigBody, resolver(forge));
  assert(created.length === 2, `the empty-body 403 shape was retried once (${created.length})`);
}

{
  const { forge, created } = forgeRejecting(new Error("gh: something went wrong"));
  await fileIssue(repo, "Generic error", bigBody, resolver(forge));
  assert(created.length === 1, `a generic Error made exactly ONE create (${created.length})`);
}

{
  const { forge, created } = forgeRejecting(
    Object.assign(new Error(""), { stdout: "", stderr: "", code: 1 }),
  );
  await fileIssue(repo, "Blank banner", bigBody, resolver(forge));
  assert(
    created.length === 2,
    `a blank-message Error with the Node banner was retried once (${created.length})`,
  );
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
