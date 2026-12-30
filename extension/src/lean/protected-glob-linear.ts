/**
 * lean/protected-glob-linear — the non-regex half of protected-globs.ts.
 *
 * The entry arrives normalised by the caller. Literal runs between doublestars
 * are searched directly; wildcard runs are walked one ordinary path segment at
 * a time with memoised prefix endpoints. No regex is compiled over a path.
 */
import {
  type MatchCache,
  fullMatch,
  pathSegments,
  segmentGroups,
  segmentMatches,
  sequenceMatches,
} from "./protected-glob-segments.ts";
import { wildcardMatches, wildcardPrefixEnds } from "./protected-glob-wildcard.ts";

type PatternParts = { chunks: string[]; under: boolean; literal: boolean };

/** Split an entry at doublestars, retaining ordinary wildcard segments. */
function patternParts(entry: string): PatternParts {
  const trailing = entry.endsWith("/");
  const segments = (trailing ? entry.slice(0, -1) : entry).split("/");
  const chunks = [""];
  let under = false;
  let literal = true;
  let previous: string | null = null;
  const append = (text: string): void => {
    chunks[chunks.length - 1] = (chunks[chunks.length - 1] as string) + text;
  };
  if (segments.length === 1) chunks.push("");
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i] as string;
    if (segment === "**") {
      if (i === segments.length - 1 && !trailing) {
        if (previous !== null) append("/");
        under = true;
      } else chunks.push("");
    } else {
      if (segment.includes("*") || segment.includes("?")) literal = false;
      if (previous !== null && previous !== "**") append("/");
      append(segment);
    }
    previous = segment;
  }
  if (trailing) {
    append("/");
    under = true;
  }
  return { chunks, under, literal };
}

/** Match literal runs between doublestars with an offset dynamic program. */
function matchLiteralParts(parts: PatternParts, file: string): boolean {
  const { chunks, under } = parts;
  const matches = chunks.map((text) => {
    const row = new Uint8Array(file.length + 1);
    if (text === "") {
      row.fill(1);
      return row;
    }
    let from = 0;
    while (from <= file.length) {
      const at = file.indexOf(text, from);
      if (at < 0) break;
      row[at] = 1;
      from = at + 1;
    }
    return row;
  });
  const final = (end: number): boolean =>
    under ? end < file.length && file.indexOf("\n", end) < 0 : end === file.length;
  if (chunks.length === 1) return matches[0]?.[0] === 1 && final(chunks[0]?.length ?? 0);

  let reachable = new Uint8Array(file.length + 1);
  if (matches[0]?.[0] === 1) reachable[chunks[0]?.length ?? 0] = 1;
  for (let index = 1; index < chunks.length; index++) {
    const prefix = new Uint8Array(file.length + 1);
    let any = 0;
    for (let at = 0; at <= file.length; at++) {
      any |= reachable[at] ?? 0;
      prefix[at] = any;
    }
    const next = new Uint8Array(file.length + 1);
    let anyNext = 0;
    const text = chunks[index] as string;
    const last = index === chunks.length - 1;
    for (let start = 0; start <= file.length; start++) {
      const zero = reachable[start] === 1;
      const positive = start > 0 && file[start - 1] === "/" && prefix[start - 1] === 1;
      if ((!zero && !positive) || matches[index]?.[start] !== 1) continue;
      const end = start + text.length;
      if (last) {
        if (final(end)) return true;
      } else {
        next[end] = 1;
        anyNext = 1;
      }
    }
    if (!last && anyNext === 0) return false;
    reachable = next;
  }
  return false;
}

/** Possible ends of one ordinary chunk at a path offset. */
function chunkEnds(chunk: string, start: number, file: string, allowPrefix: boolean): number[] {
  const patterns = chunk.split("/");
  let offsets = [start];
  for (let i = 0; i < patterns.length; i++) {
    const last = i === patterns.length - 1;
    const next: number[] = [];
    for (const offset of offsets) {
      if (last && (patterns[i] as string) === "") {
        next.push(offset);
        continue;
      }
      let slash = file.indexOf("/", offset);
      if (slash < 0) slash = file.length;
      const text = file.slice(offset, slash);
      const pattern = patterns[i] as string;
      if (last && allowPrefix) {
        const ends = wildcardPrefixEnds(pattern, text);
        for (let end = 0; end < ends.length; end++) if (ends[end]) next.push(offset + end);
      } else if (wildcardMatches(pattern, text)) {
        if (last) next.push(slash);
        else if (slash < file.length) next.push(slash + 1);
      }
    }
    offsets = next;
    if (offsets.length === 0) break;
  }
  return offsets;
}

/** Match wildcard chunks between doublestars with linear segment endpoints. */
function matchWildcardParts(parts: PatternParts, file: string): boolean {
  const { chunks, under } = parts;
  const slashes: number[] = [];
  for (let i = 0; i < file.length; i++) if (file[i] === "/") slashes.push(i);
  const lowerBound = (target: number): number => {
    let low = 0;
    let high = slashes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((slashes[middle] as number) < target) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const lastIndex = chunks.length - 1;
  const segments = pathSegments(file);
  const groups = segmentGroups(segments);
  const cache: MatchCache = { full: new Map(), prefix: new Map() };
  const finalPatterns = (chunks[lastIndex] as string).split("/");
  const finalSequence = sequenceMatches(chunks[lastIndex] as string, segments, groups, cache);
  const finalTable = finalSequence[0] as Array<number[] | undefined>;
  const tables = new Map<number, Array<number[] | undefined>>();
  const table = (index: number): Array<number[] | undefined> => {
    if (index === lastIndex) return finalTable;
    const hit = tables.get(index);
    if (hit !== undefined) return hit;
    const result = segmentMatches(chunks[index] as string, segments, groups, true, cache);
    tables.set(index, result);
    return result;
  };
  const offsetSegment = new Uint32Array(file.length + 1);
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === undefined) continue;
    for (let at = segment.start; at <= segment.end; at++) offsetSegment[at] = i;
  }
  const earliest = (ends: number[]): number => {
    let result = ends[0] as number;
    for (const end of ends) if (end < result) result = end;
    return result;
  };
  const final = (end: number): boolean =>
    under ? end < file.length && file.indexOf("\n", end) < 0 : end === file.length;
  const finalStarts = new Uint8Array(file.length + 2);
  if (lastIndex > 0) {
    for (let i = 1; i < segments.length; i++) {
      for (const end of finalTable[i] ?? []) {
        if (final(end)) {
          finalStarts[segments[i]?.start ?? 0] = 1;
          break;
        }
      }
    }
    for (let i = file.length; i >= 0; i--)
      finalStarts[i] = (finalStarts[i] ?? 0) | (finalStarts[i + 1] ?? 0);
  }
  const finalMemo = new Map<number, boolean>();
  const finalFrom = (offset: number): boolean => {
    const known = finalMemo.get(offset);
    if (known !== undefined) return known;
    let result = false;
    const finalChunk = chunks[lastIndex] as string;
    if (finalChunk === "") {
      result = final(offset);
    } else {
      const segmentIndex = offsetSegment[offset] as number;
      const segment = segments[segmentIndex];
      if (segment !== undefined) {
        const firstText = file.slice(offset, segment.end);
        if (fullMatch(cache, finalPatterns[0] as string, firstText)) {
          if (finalPatterns.length === 1) result = final(segment.end);
          else if (segmentIndex + 1 < segments.length) {
            for (const end of finalSequence[1]?.[segmentIndex + 1] ?? []) {
              if (final(end)) {
                result = true;
                break;
              }
            }
          }
        }
      }
    }
    if (!result && lastIndex > 0 && offset < file.length) result = finalStarts[offset + 1] === 1;
    finalMemo.set(offset, result);
    return result;
  };
  if (lastIndex === 0) return finalFrom(0);

  let offset = 0;
  // With another doublestar after the next chunk, the earliest end dominates.
  for (let index = 0; index < lastIndex - 1; index++) {
    const exact = chunkEnds(chunks[index] as string, offset, file, true);
    if (exact.length > 0) {
      offset = earliest(exact);
      continue;
    }
    if (index === 0) return false;
    const matches = table(index);
    let found = false;
    for (let slash = lowerBound(offset); slash < slashes.length; slash++) {
      const ends = matches[slash + 1];
      if (ends !== undefined && ends.length > 0) {
        offset = earliest(ends);
        found = true;
        break;
      }
    }
    if (!found) return false;
  }

  // The penultimate end determines whether the final chunk can start in the
  // same segment, so retain every candidate instead of collapsing to the first.
  const penultimate = lastIndex - 1;
  const candidates = chunkEnds(chunks[penultimate] as string, offset, file, true);
  if (penultimate > 0) {
    const matches = table(penultimate);
    for (let slash = lowerBound(offset); slash < slashes.length; slash++) {
      candidates.push(...(matches[slash + 1] ?? []));
    }
  }
  const seen = new Set<number>();
  for (const end of candidates) {
    if (!seen.has(end) && finalFrom(end)) return true;
  }
  return false;
}

/** Match a normalised entry against a path within the shared OS-limit guard. */
export function linearProtectedGlobMatches(entry: string, file: string): boolean {
  const parts = patternParts(entry);
  return parts.literal ? matchLiteralParts(parts, file) : matchWildcardParts(parts, file);
}
