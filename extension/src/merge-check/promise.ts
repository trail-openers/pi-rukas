/** Ground quoted promises in the ticket or in lines that survive the change. */
import { execp } from "../exec.ts";

export type PromiseHit =
  | { quote: string; source: "ticket" }
  | { quote: string; source: "file"; file: string; line: number };

interface SourceLine {
  file: string;
  line: number;
  text: string;
}

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

function quotes(claim: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of claim.matchAll(/"([^"]+)"/g)) {
    const quote = collapse(match[1] ?? "");
    if (quote.length < 20 || seen.has(quote)) continue;
    seen.add(quote);
    out.push(quote);
  }
  return out;
}

/** Parse git grep's NUL-separated `ref:path`, line-number and content fields. */
function sourceLines(output: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let at = 0;
  while (at < output.length) {
    const headerEnd = output.indexOf("\0", at);
    if (headerEnd < 0) break;
    const header = output.slice(at, headerEnd);
    const numberEnd = output.indexOf("\0", headerEnd + 1);
    if (numberEnd < 0) break;
    const colon = header.indexOf(":");
    const line = Number(output.slice(headerEnd + 1, numberEnd));
    const contentEnd = output.indexOf("\n", numberEnd + 1);
    const end = contentEnd < 0 ? output.length : contentEnd;
    if (colon >= 0 && Number.isInteger(line))
      lines.push({
        file: header.slice(colon + 1),
        line,
        text: output.slice(numberEnd + 1, end),
      });
    at = contentEnd < 0 ? output.length : contentEnd + 1;
  }
  return lines;
}

/** A fixed-string grep, with exit 1 meaning only that there are no matches. */
async function grep(cwd: string, ref: string, needle: string): Promise<SourceLine[]> {
  try {
    const { stdout } = await execp("git", {
      argv: ["grep", "-F", "-I", "-n", "-z", "-e", needle, ref, "--"],
      cwd,
      maxBuffer: 64 * 1024 * 1024,
    });
    return sourceLines(stdout);
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && err.code === 1) return [];
    throw err;
  }
}

function isTestFile(file: string): boolean {
  return /(?:^|[^a-z0-9])(?:tests?|specs?)(?:[^a-z0-9]|$)/.test(file.toLowerCase());
}

function eligible(line: SourceLine): boolean {
  if (/\.(?:md|txt|adoc|rst)$/i.test(line.file) || isTestFile(line.file)) return true;
  return /^\s*(?:#|\/\/|\/\*|\*|--)/.test(line.text);
}

/**
 * Find every quoted promise in `claim`. A base hit must be in an eligible source and the very same
 * line (apart from whitespace) must still occur at `merged`; an edited old promise is not evidence.
 */
export async function promiseHits(o: {
  cwd: string;
  base: string;
  merged: string;
  ticket: string;
  claim: string;
}): Promise<PromiseHit[]> {
  const hits: PromiseHit[] = [];
  const ticketText = collapse(o.ticket);
  for (const quote of quotes(o.claim)) {
    if (ticketText.includes(quote)) hits.push({ quote, source: "ticket" });
    // The longest word narrows the fixed grep without losing whitespace-insensitive matches.
    const needle = quote.split(" ").sort((a, b) => b.length - a.length)[0] ?? quote;
    const [baseLines, mergedLines] = await Promise.all([
      grep(o.cwd, o.base, needle),
      grep(o.cwd, o.merged, needle),
    ]);
    const merged = new Set(mergedLines.map((line) => `${line.file}\0${collapse(line.text)}`));
    const hit = baseLines.find(
      (line) =>
        eligible(line) &&
        collapse(line.text).includes(quote) &&
        merged.has(`${line.file}\0${collapse(line.text)}`),
    );
    if (hit !== undefined) hits.push({ quote, source: "file", file: hit.file, line: hit.line });
  }
  return hits;
}
