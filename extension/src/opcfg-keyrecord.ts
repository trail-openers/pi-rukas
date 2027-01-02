/**
 * opcfg-keyrecord — redacted leaf-key comparison for protected config files.
 *
 * The restore guard owns the bytes and the decision to restore. This module only
 * answers what kind of key-set change the bytes represent: unchanged, changed,
 * or unknown. It deliberately has no YAML/INI dependency and never renders a
 * value. A scan that cannot complete is unknown rather than an exoneration.
 */

import { neutraliseEvidence } from "./comment-evidence.ts";
import { neutraliseFenceEntry } from "./plan-fence-render.ts";

/** Maximum bytes decoded from either side of one comparison. */
export const OPCFG_KEY_RECORD_MAX_BYTES = 64 * 1024;
/** Maximum leaf keys retained from either side before the comparison is unknown. */
export const OPCFG_KEY_RECORD_MAX_ENTRIES = 128;
/** Maximum UTF-16 units retained from one key path before neutralisation. */
export const OPCFG_KEY_PATH_MAX_UNITS = 40;
/** Maximum UTF-16 units in the complete clause, including its count tail. */
export const OPCFG_KEY_CLAUSE_MAX_UNITS = 160;
/** Maximum number of key paths named in a changed clause. */
export const OPCFG_KEY_PATH_LIMIT = 5;

const YAML_KEY_PREFIX = "\0Y";
const GIT_KEY_PREFIX = "\0G";

function encodeKey(prefix: string, parts: string[]): string {
  return prefix + JSON.stringify(parts);
}

/** Decode only scanner-owned identities; sensitive git subsections stay redacted. */
function displayPath(key: string): string {
  const prefix = key.slice(0, 2);
  if (prefix !== YAML_KEY_PREFIX && prefix !== GIT_KEY_PREFIX) return key;
  try {
    const parts: unknown = JSON.parse(key.slice(2));
    if (!Array.isArray(parts) || !parts.every((part): part is string => typeof part === "string")) {
      return "[redacted]";
    }
    if (prefix === GIT_KEY_PREFIX && parts.some((part) => /[@:]/.test(part))) {
      return "[redacted]";
    }
    return parts.join(".");
  } catch {
    return "[redacted]";
  }
}

type ScanResult = { ok: true; keys: Set<string>; overCap: boolean } | { ok: false };

class ParseFailure extends Error {}
class EntryCap extends Error {}

function unknown(reason: string): string {
  return `; key set unknown (${reason})`;
}

function addKey(keys: Set<string>, key: string): void {
  keys.add(key);
  if (keys.size > OPCFG_KEY_RECORD_MAX_ENTRIES) throw new EntryCap();
}

function decode(bytes: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

/** Scan one snapshot; parsing failures and cap hits remain distinct to the caller. */
function scan(target: string, bytes: Buffer): ScanResult {
  const text = decode(bytes);
  if (text === null) return { ok: false };
  try {
    return /\.ya?ml$/i.test(target) ? scanYaml(text) : scanGit(text);
  } catch (err) {
    if (err instanceof EntryCap) {
      return { ok: true, keys: new Set(), overCap: true };
    }
    return { ok: false };
  }
}

// ---------------------------------------------------------------- YAML maps

type YamlLine = { indent: number; text: string };

/** A quote starts a YAML quoted token only at a token boundary, not in an apostrophe. */
function yamlQuoteCanStart(text: string, index: number): boolean {
  if (index === 0) return true;
  let previous = index - 1;
  while (previous >= 0 && /\s/.test(text.charAt(previous))) previous--;
  return previous < 0 || ":,[{".includes(text.charAt(previous));
}

/** Remove a YAML comment without treating a quoted # as a comment. */
function yamlWithoutComment(text: string): string {
  let quote = "";
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = "";
      continue;
    }
    if ((c === '"' || c === "'") && yamlQuoteCanStart(text, i)) {
      quote = c;
      continue;
    }
    if (c === "#" && (i === 0 || /\s/.test(text.charAt(i - 1)))) return text.slice(0, i);
  }
  return text;
}

function yamlLines(text: string): YamlLine[] | null {
  const lines: YamlLine[] = [];
  let content = false;
  let ended = false;
  let document = false;
  let blockParentIndent: number | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const leading = raw.match(/^[ \t]*/)?.[0] ?? "";
    const spaces = raw.match(/^ */)?.[0].length ?? 0;
    if (blockParentIndent !== null) {
      if (raw.trim() === "" || spaces > blockParentIndent) continue;
      blockParentIndent = null;
    }
    if (leading.includes("\t")) return null;
    const withoutComment = yamlWithoutComment(raw).trim();
    if (withoutComment === "") continue;
    if (withoutComment === "---") {
      if (content || document || ended) return null;
      document = true;
      continue;
    }
    if (withoutComment === "...") {
      if (ended) return null;
      ended = true;
      continue;
    }
    if (ended) return null;
    content = true;
    lines.push({ indent: leading.length, text: withoutComment });
    const mapping = yamlMapping(withoutComment);
    if (mapping !== null && yamlBlockHeaderIsValid(mapping.value)) {
      blockParentIndent = leading.length;
    }
  }
  return lines;
}

/** Split at the mapping colon, ignoring colons inside quoted keys/values. */
function yamlMapping(text: string): { key: string; value: string } | null {
  let quote = "";
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && text[i + 1] === "'") i++;
      else if (c === "'") quote = "";
      continue;
    }
    if ((c === '"' || c === "'") && yamlQuoteCanStart(text, i)) {
      quote = c;
      continue;
    }
    if (c === ":" && (i + 1 === text.length || /\s/.test(text.charAt(i + 1)))) {
      return { key: text.slice(0, i).trim(), value: text.slice(i + 1).trim() };
    }
  }
  return null;
}

function yamlKey(raw: string): string | null {
  if (raw === "") return null;
  if (raw.startsWith("'")) {
    if (raw.length < 2 || !raw.endsWith("'")) return null;
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  if (raw.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(raw);
      return typeof value === "string" ? value : null;
    } catch {
      return null;
    }
  }
  return raw;
}

function yamlBlockHeaderIsValid(raw: string): boolean {
  return /^[|>][+-]?$/.test(raw);
}

/** Values are inspected only to recognize unsupported syntax, never retained. */
function yamlValueIsValid(raw: string): boolean {
  // Flow collections can contain nested mappings; without a full parser they
  // must fail closed rather than look like a scalar leaf.
  if (/^[|>]/.test(raw) && !yamlBlockHeaderIsValid(raw)) return false;
  let quote = "";
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charAt(i);
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = "";
      continue;
    }
    if (quote === "'") {
      if (c === "'" && raw[i + 1] === "'") i++;
      else if (c === "'") quote = "";
      continue;
    }
    if ((c === '"' || c === "'") && yamlQuoteCanStart(raw, i)) {
      quote = c;
      continue;
    }
    if (c === "[" || c === "]" || c === "{" || c === "}") return false;
    if (c === ":" && /\s/.test(raw.charAt(i + 1))) return false;
  }
  return quote === "";
}

function yamlSequenceItemIsValid(text: string): boolean {
  if (!/^-(\s|$)/.test(text)) return false;
  const item = text.slice(1).trim();
  return item === "" || (yamlMapping(item) === null && yamlValueIsValid(item));
}

function scanYaml(text: string): ScanResult {
  const lines = yamlLines(text);
  if (lines === null) return { ok: false };
  const keys = new Set<string>();
  const mappings = new Set<string>();
  if (lines.length === 0) return { ok: true, keys, overCap: false };
  let index = 0;
  try {
    const parseMap = (indent: number, prefix: string[]): void => {
      while (index < lines.length) {
        const line = lines[index];
        if (line === undefined) break;
        if (line.indent < indent) return;
        if (line.indent > indent || line.text.startsWith("-")) throw new ParseFailure();
        const mapping = yamlMapping(line.text);
        if (mapping === null) throw new ParseFailure();
        const key = yamlKey(mapping.key);
        if (key === null) throw new ParseFailure();
        const full = encodeKey(YAML_KEY_PREFIX, [...prefix, key]);
        if (mappings.has(full)) throw new ParseFailure();
        mappings.add(full);
        index++;
        if (mapping.value !== "") {
          if (!yamlValueIsValid(mapping.value)) throw new ParseFailure();
          if (keys.has(full)) throw new ParseFailure();
          addKey(keys, full);
          const next = lines[index];
          if (
            next !== undefined &&
            next.indent > indent &&
            !yamlBlockHeaderIsValid(mapping.value)
          ) {
            throw new ParseFailure();
          }
          if (next !== undefined && next.indent > indent) {
            while (index < lines.length) {
              const nested = lines[index];
              if (nested === undefined || nested.indent <= indent) break;
              index++;
            }
          }
          continue;
        }
        const next = lines[index];
        if (next !== undefined && next.indent > indent) {
          if (/^-(\s|$)/.test(next.text)) {
            // A scalar sequence is one leaf value of this map key; its items
            // are not additional YAML map paths. Validate the items rather
            // than skipping malformed YAML and calling the key set unchanged.
            if (keys.has(full)) throw new ParseFailure();
            addKey(keys, full);
            const sequenceIndent = next.indent;
            while (index < lines.length) {
              const nested = lines[index];
              if (nested === undefined || nested.indent <= indent) break;
              if (nested.indent !== sequenceIndent || !yamlSequenceItemIsValid(nested.text)) {
                throw new ParseFailure();
              }
              index++;
            }
          } else {
            parseMap(next.indent, [...prefix, key]);
          }
        } else {
          if (keys.has(full)) throw new ParseFailure();
          addKey(keys, full);
        }
      }
    };
    const first = lines[0];
    if (first === undefined) throw new ParseFailure();
    parseMap(first.indent, []);
    if (index !== lines.length) throw new ParseFailure();
  } catch (err) {
    if (err instanceof EntryCap) throw err;
    return { ok: false };
  }
  return { ok: true, keys, overCap: false };
}

// ---------------------------------------------------------------- git INI

function gitSection(raw: string): string | null {
  const match = raw.match(/^\[([^\]\s]+)(?:\s+"((?:\\.|[^"\\])*)")?\]\s*(?:[#;].*)?$/);
  const name = match?.[1];
  if (name === undefined) return null;
  const subsection = match?.[2];
  return subsection === undefined
    ? name
    : `${name}.${subsection.replace(/\\(.)/g, (_match, escaped: string) => escaped)}`;
}

function gitValueIsValid(raw: string): boolean {
  let quote = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charAt(i);
    if (quote) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = false;
      continue;
    }
    if (c === '"') {
      quote = true;
      continue;
    }
    if ((c === "#" || c === ";") && (i === 0 || /\s/.test(raw.charAt(i - 1)))) break;
  }
  return !quote;
}

function gitContinues(raw: string): boolean {
  let quote = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quote = false;
      continue;
    }
    if (c === '"') {
      quote = true;
      continue;
    }
    if ((c === "#" || c === ";") && (i === 0 || /\s/.test(raw.charAt(i - 1)))) return false;
  }
  let slashes = 0;
  for (let i = raw.length - 1; i >= 0 && raw[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

function scanGit(text: string): ScanResult {
  const keys = new Set<string>();
  let section: string | null = null;
  let continuing = false;
  let continuedValue = "";
  for (const raw of text.split(/\r?\n/)) {
    if (continuing) {
      continuedValue += `\n${raw}`;
      if (gitContinues(raw)) continue;
      if (!gitValueIsValid(continuedValue)) return { ok: false };
      continuing = false;
      continuedValue = "";
      continue;
    }
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      section = gitSection(line);
      if (section === null) return { ok: false };
      continue;
    }
    if (section === null) return { ok: false };
    const equals = line.indexOf("=");
    const key = (equals < 0 ? line : line.slice(0, equals))
      .trim()
      .replace(/\s+[#;].*$/, "")
      .trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(key)) return { ok: false };
    if (equals >= 0) {
      const value = line.slice(equals + 1);
      if (gitContinues(raw)) {
        continuing = true;
        continuedValue = value;
      } else if (!gitValueIsValid(value)) return { ok: false };
    }
    addKey(keys, encodeKey(GIT_KEY_PREFIX, [section.toLowerCase(), key.toLowerCase()]));
  }
  if (continuing) return { ok: false };
  return { ok: true, keys, overCap: false };
}

// ---------------------------------------------------------------- rendering

function renderPath(key: string): string {
  const path = displayPath(key);
  // Count UTF-16 units, but never leave a lone surrogate at the cut.
  let end = 0;
  for (const c of path) {
    if (end + c.length > OPCFG_KEY_PATH_MAX_UNITS) break;
    end += c.length;
  }
  return neutraliseEvidence(neutraliseFenceEntry(path.slice(0, end)));
}

type ChangedPath = { key: string; side: "added" | "removed" };

function changedClause(added: string[], removed: string[]): string {
  const all: ChangedPath[] = [
    ...added.map((key) => ({ key, side: "added" as const })),
    ...removed.map((key) => ({ key, side: "removed" as const })),
  ].sort((a, b) => {
    const left = displayPath(a.key);
    const right = displayPath(b.key);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  for (let count = Math.min(OPCFG_KEY_PATH_LIMIT, all.length); count >= 0; count--) {
    const selected = all.slice(0, count);
    const clause = renderChanged(added, removed, selected);
    if (clause.length <= OPCFG_KEY_CLAUSE_MAX_UNITS) return clause;
  }
  return `; key set changed (added: +${added.length} more; removed: +${removed.length} more)`;
}

function renderChanged(added: string[], removed: string[], selected: ChangedPath[]): string {
  const side = (label: "added" | "removed", total: string[]): string => {
    const shown = selected
      .filter((entry) => entry.side === label)
      .map((entry) => renderPath(entry.key));
    const omitted = total.length - shown.length;
    const tail = omitted > 0 ? `${shown.length > 0 ? ", " : ""}+${omitted} more` : "";
    return `${label}: ${shown.length === 0 && total.length === 0 ? "none" : `${shown.join(", ")}${tail}`}`;
  };
  return `; key set changed (${side("added", added)}; ${side("removed", removed)})`;
}

/**
 * Render the key-set part of one restore disclosure. `after === undefined`
 * means the post-child read failed; `null` means the path was absent. No value
 * from either snapshot is included in the returned text.
 */
export function keySetClause(
  target: string,
  baseline: Buffer | null,
  after: Buffer | null | undefined,
): string {
  try {
    if (after === undefined) return unknown("unreadable after");
    if (baseline === null) return unknown("created file, no baseline");
    if (baseline.length > OPCFG_KEY_RECORD_MAX_BYTES) return unknown("baseline over cap");
    if (after !== null && after.length > OPCFG_KEY_RECORD_MAX_BYTES) {
      return unknown("after over cap");
    }
    const before = scan(target, baseline);
    if (!before.ok) return unknown("unparsable");
    if (before.overCap) return unknown("baseline over cap");
    const current =
      after === null
        ? { ok: true as const, keys: new Set<string>(), overCap: false }
        : scan(target, after);
    if (!current.ok) return unknown("unparsable");
    if (current.overCap) return unknown("after over cap");
    const added = [...current.keys].filter((key) => !before.keys.has(key)).sort();
    const removed = [...before.keys].filter((key) => !current.keys.has(key)).sort();
    if (added.length === 0 && removed.length === 0) return "; key set unchanged";
    return changedClause(added, removed);
  } catch {
    // Classification is disclosure only. A malformed or unexpected snapshot
    // must never prevent the guard from restoring the original bytes.
    return unknown("unparsable");
  }
}
