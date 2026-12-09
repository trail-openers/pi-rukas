/**
 * forge-refusal-classify — what a forge or proxy refusal says about the bytes we
 * sent, bounded and inert the way a probe cause is.
 *
 * A self-hosted GitLab behind a proxy answered an over-large issue description
 * with an HTML 403 page. The filing layer collapsed every rejection into
 * `{ reason: "create-error", detail: err.message }`, so that page — kilobytes of
 * markup — travelled into the operator's report as one unbounded detail string,
 * and nothing told the operator the one fact they needed: the transport refused
 * the SIZE of the body. The detail must therefore be classified, redacted and
 * bounded, and must carry the two measurements that make the diagnosis checkable:
 * the child's exit code and the number of bytes we sent.
 *
 * Rules, in the order they are applied:
 *
 *   1. **HTML is the classification, not the content.** A reply whose text reads as
 *      an HTML document (or is empty, which is what a refusal with no page looks
 *      like) is reported as a proxy or body-too-large refusal. The page itself is
 *      NEVER quoted — a proxy's error page carries host names, request ids and
 *      sometimes credentials, and none of it helps a reader who already knows the
 *      request was refused.
 *   2. **A status only when the page names one plainly.** `403`/`413` as a bare
 *      number is the page's own report and is carried; `Forbidden`, `HTTP/1.1 403
 *      Forbidden`, or `status=403` are the page's prose, and a report that lifted
 *      digits out of them would state a status the page never gave as a number.
 *      When no plain number appears, the report says no status was readable.
 *   3. **Bounded and redacted the way `probe-cause.ts` bounds its causes** —
 *      redact, bind, redact the bound — and markdown/marker characters are
 *      neutralised, because this text lands in an operator-facing report.
 *   4. **Anything that is not a refusal stays a create error** and is never
 *      retried: a generic create failure can mean the issue exists and only the
 *      read-back failed, and a retry on that files a duplicate in public.
 */
import { REDACTED, redactSecrets } from "./secret-patterns.ts";

/** What the classifier decided about a rejection. */
export type ForgeRefusalKind =
  /** An HTML page, or an empty reply, from the forge or a proxy in front of it. */
  | "html-refusal"
  /** Anything else the create failed with. */
  | "create-error";

/** A classified refusal, in the shape a filing failure's detail carries. */
export interface ForgeRefusal {
  kind: ForgeRefusalKind;
  /** The child's exit code, when the executor reported one. */
  exitCode?: number;
  /** The UTF-8 bytes of the body we sent. */
  bytesSent: number;
  /** The HTTP status the refusal page named in plain numeric form. */
  httpStatus?: string;
  /** Why there is no status to report, when there is none. */
  statusUnreadable?: true;
  /** The bounded, redacted, never-quoted description of the reply. */
  detail: string;
}

/** The fields an executor rejection carries (`execp` / `promisify(exec)` shape). */
type Rejection = { message?: unknown; stderr?: unknown; stdout?: unknown; code?: unknown };

/** The longest detail this module will emit, in code points. */
const MAX_DETAIL_CHARS = 200;

/** A reply that IS an HTML document (rather than prose that mentions it). */
const HTML_DOC = /^\s*(?:<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i;

/** The page's own numeric status, and nothing else: a bare 3-digit number on its own. */
const PLAIN_STATUS = /(?<![\d.])(4\d\d|5\d\d)(?![\d.])/;

/** Words a refusal page carries that make an empty reply still read as a refusal. */
const REFUSAL_WORDS =
  /\b(?:forbidden|unauthorized|payment required|too large|payload|request entity|gateway|bad gateway|service unavailable)\b/i;

/** The single tag a truncated page can still carry, when the doc shape did not survive. */
const HTML_TAG = /<(?:html|head|body|title|doctype)\b/i;

/** Markdown / marker neutralisation — the same hazards `probe-cause.ts` names. */
function neutralise(s: string): string {
  return s
    .replace(/\s+/g, " ")
    .replace(/`{3,}/g, "'''")
    .replace(/`/g, "")
    .replace(/<!--/g, "‹--")
    .replace(/-->/g, "--›")
    .replace(/<{3,}/g, "‹‹‹")
    .replace(/>{3,}/g, "›››");
}

/** Redact, bind, redact the bound — the order `probe-cause.ts` argues for. */
function bound(text: string): string {
  const chars = Array.from(redactSecrets(text).text);
  if (chars.length <= MAX_DETAIL_CHARS) return chars.join("");
  const cut = chars.slice(0, MAX_DETAIL_CHARS).join("");
  const open = cut.lastIndexOf(REDACTED);
  const safe =
    open > MAX_DETAIL_CHARS - REDACTED.length && !cut.endsWith(REDACTED)
      ? cut.slice(0, Math.max(0, open))
      : cut;
  return redactSecrets(safe).text;
}

/** The reply's text: whatever the CLI wrote, on whichever stream it wrote it. */
/**
 * The rejection's REPLY — what the forge or the proxy answered, on whichever
 * stream the CLI put it on, or as the whole thrown value.
 *
 * A rejection's `message` is read ONLY when no stream carried anything, and only
 * as a last resort: `promisify(exec)` builds it from the command it ran plus the
 * CLI's own complaint, so the shell's exit status arrives there (`gh: HTTP 403
 * (rate limit exceeded)` thrown as a plain string, a usage banner, a parse
 * error). Reading the message unconditionally turned every rate-limit or auth
 * failure into "a proxy refused our bytes", and a retry on that classification
 * files a duplicate when the create actually landed. A proxy's page, by
 * contrast, is bytes the child echoed — which is what a refusal by SIZE is.
 */
function replyText(e: Rejection, err: unknown): string {
  const streams = [e.stdout, e.stderr].filter((v): v is string => typeof v === "string");
  const echoed = streams.join("\n").trim();
  if (echoed !== "") return echoed;
  // A rejection that carried no stream bytes and is not an Error is a value the
  // CLI threw whole (a bare response body, a proxy page handed up as a string).
  // An Error's message is its own complaint and never a page — see above.
  return err instanceof Error || typeof err === "string" ? "" : String(err ?? "").trim();
}

/** What a rejection's own text says, for the detail of an unclassified failure. */
function messageText(err: unknown, e: Rejection): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) {
    return err.message || (typeof e.stderr === "string" ? e.stderr : "create failed");
  }
  return String(err ?? "create failed");
}

/** Is this reply a refusal PAGE, rather than the caller's own CLI complaint? */
function isHtmlRefusal(text: string): boolean {
  if (text === "") return false;
  return HTML_DOC.test(text) || HTML_TAG.test(text) || REFUSAL_WORDS.test(text);
}

/**
 * The shape of a create that answered nothing at all.
 *
 * A CLI that exits non-zero and writes neither stdout nor stderr left the driver
 * with no reply — the shape a proxy that drops the request, or a forge that
 * refuses a body over its size limit without a page, actually leaves. A rejection
 * that carries TEXT is the CLI's own complaint (an auth failure, a missing binary,
 * a parse error) and is not a refusal we can classify, whatever words it happens
 * to contain: misreading one as a size refusal would retry a create that may have
 * landed, and the retry files a duplicate in public.
 */
/**
 * The shape of a create that answered nothing at all.
 *
 * A CLI that exits non-zero and writes no reply anywhere — no stdout, no stderr,
 * and no message of its own — left the driver with no answer, which is the shape
 * a proxy that drops an over-large request without a page actually leaves. An
 * empty reply is reported as a refusal because that is what it is, and it is the
 * one case a status genuinely cannot be read from it.
 */
function emptyReply(e: Rejection, err: unknown): boolean {
  return (
    replyText(e, err) === "" &&
    (err instanceof Error ? err.message.trim() === "" : messageText(err, e).trim() === "")
  );
}

/**
 * The status the page itself names as a number.
 *
 * `PLAIN_STATUS` demands the three digits stand alone (no digit or dot either
 * side), so a page that says `403 Forbidden` yields `403` and one that says
 * `HTTP/1.1 403` yields `403` (`1.1` is separated by `/`), while a page carrying
 * only prose, or only `104030`-shaped noise, yields nothing at all.
 */
function plainStatusOf(text: string): string | undefined {
  return PLAIN_STATUS.exec(text)?.[1];
}

/**
 * The create failure, classified.
 *
 * `bytesSent` is the UTF-8 size of the body the caller handed the transport — the
 * number that makes "the proxy refused at ~4.5 KB" checkable against our own
 * behaviour, and one the caller has and the child does not.
 */
export function classifyForgeRejection(err: unknown, bytesSent: number): ForgeRefusal {
  const e = (err ?? {}) as Rejection;
  const code = typeof e.code === "number" ? e.code : undefined;
  const text = replyText(e, err);
  const plain = messageText(err, e);
  const refusal = emptyReply(e, err) || isHtmlRefusal(text);
  // A rejection that is neither a page nor the empty-reply shape is an ordinary
  // create error: an auth failure, a missing CLI, a timeout. Those are never
  // retried, because the create may have landed and only the read-back failed.
  if (!refusal) {
    return {
      kind: "create-error",
      ...(code === undefined ? {} : { exitCode: code }),
      bytesSent,
      detail: bound(neutralise(plain.split("\n").find((l) => l.trim() !== "") ?? "create failed")),
    };
  }
  // The status is read from the PAGE alone. A CLI's `HTTP 403` in its own message
  // is not a page naming its status, and lifting that number would report the
  // proxy's verdict on bytes the proxy may never have seen.
  const status = text === "" ? undefined : plainStatusOf(text);
  // The page's own words, minus the page: one line, neutralised, redacted, bound.
  // Nothing here quotes markup — the shape the reader acts on is the
  // classification, not the document.
  const summary =
    text === ""
      ? "the forge answered an empty body"
      : `the forge answered an HTML error page (${text.length} bytes)`;
  return {
    kind: "html-refusal",
    ...(code === undefined ? {} : { exitCode: code }),
    bytesSent,
    ...(status === undefined ? { statusUnreadable: true as const } : { httpStatus: status }),
    detail: bound(
      neutralise(
        `${summary}${status === undefined ? "; no status was readable in the page" : `; the page names status ${status}`}`,
      ),
    ),
  };
}

/** Should a create that failed this way be retried once, compact? */
export function retryableRefusal(r: ForgeRefusal): boolean {
  return r.kind === "html-refusal";
}

/**
 * The failure detail a filing carries, naming the transport's refusal and the two
 * measurements. Kept to one line so a report stays readable.
 */
export function refusalDetailLines(r: ForgeRefusal, retried: boolean): string {
  const bits = [
    r.kind === "html-refusal"
      ? "the forge or a proxy in front of it refused the request (a proxy or body-too-large refusal)"
      : "the forge's create call failed",
    `exit code ${r.exitCode === undefined ? "unreadable" : String(r.exitCode)}`,
    `${String(r.bytesSent)} bytes sent`,
    r.httpStatus === undefined
      ? r.kind === "html-refusal"
        ? "no HTTP status was readable in the reply"
        : undefined
      : `HTTP ${r.httpStatus}`,
    retried ? "retried once with the compact body" : undefined,
  ].filter((b): b is string => b !== undefined);
  return `${r.detail} (${bits.join(", ")})`;
}
