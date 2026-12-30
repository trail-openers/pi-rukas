/** Bit-parallel ordinary-segment sequence matching for protected globs. */
import { wildcardMatches, wildcardPrefixEnds } from "./protected-glob-wildcard.ts";

export type PathSegment = { text: string; start: number; end: number };
export type SegmentGroup = { text: string; indices: number[] };
export type MatchCache = {
  full: Map<string, Map<string, boolean>>;
  prefix: Map<string, Map<string, Uint8Array>>;
};
type Bits = Uint32Array;

export function pathSegments(file: string): PathSegment[] {
  const texts = file.split("/");
  const result: PathSegment[] = [];
  let start = 0;
  for (const text of texts) {
    result.push({ text, start, end: start + text.length });
    start += text.length + 1;
  }
  return result;
}

export function segmentGroups(segments: PathSegment[]): SegmentGroup[] {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < segments.length; i++) {
    const text = (segments[i] as PathSegment).text;
    const indices = groups.get(text);
    if (indices === undefined) groups.set(text, [i]);
    else indices.push(i);
  }
  return Array.from(groups, ([text, indices]) => ({ text, indices }));
}

function fullRow(cache: MatchCache, pattern: string): Map<string, boolean> {
  let row = cache.full.get(pattern);
  if (row === undefined) {
    row = new Map();
    cache.full.set(pattern, row);
  }
  return row;
}

export function fullMatch(cache: MatchCache, pattern: string, text: string): boolean {
  const row = fullRow(cache, pattern);
  const hit = row.get(text);
  if (hit !== undefined) return hit;
  const result = wildcardMatches(pattern, text);
  row.set(text, result);
  return result;
}

function prefixMatch(cache: MatchCache, pattern: string, text: string): Uint8Array {
  let row = cache.prefix.get(pattern);
  if (row === undefined) {
    row = new Map();
    cache.prefix.set(pattern, row);
  }
  const hit = row.get(text);
  if (hit !== undefined) return hit;
  const result = wildcardPrefixEnds(pattern, text);
  row.set(text, result);
  return result;
}

const words = (length: number): number => Math.ceil(length / 32);
const allBits = (length: number): Bits => {
  const result = new Uint32Array(words(length));
  result.fill(0xffffffff);
  const remainder = length & 31;
  if (remainder !== 0 && result.length > 0) result[result.length - 1] = (1 << remainder) - 1;
  return result;
};
const setBit = (bits: Bits, index: number): void => {
  bits[index >> 5] = (bits[index >> 5] as number) | (1 << (index & 31));
};
const hasBit = (bits: Bits, index: number): boolean =>
  ((bits[index >> 5] as number) & (1 << (index & 31))) !== 0;
const shiftRight = (source: Bits, amount: number): Bits => {
  const result = new Uint32Array(source.length);
  const wordShift = amount >> 5;
  const bitShift = amount & 31;
  for (let i = 0; i < result.length; i++) {
    const from = i + wordShift;
    let value = from < source.length ? (source[from] as number) >>> bitShift : 0;
    if (bitShift !== 0 && from + 1 < source.length) {
      value |= (source[from + 1] as number) << (32 - bitShift);
    }
    result[i] = value >>> 0;
  }
  return result;
};
const andBits = (left: Bits, right: Bits): Bits => {
  const result = new Uint32Array(left.length);
  for (let i = 0; i < result.length; i++) result[i] = (left[i] as number) & (right[i] as number);
  return result;
};

function fullBits(
  pattern: string,
  segments: PathSegment[],
  groups: SegmentGroup[],
  cache: MatchCache,
): Bits {
  const result = new Uint32Array(words(segments.length));
  for (const group of groups) {
    if (!fullMatch(cache, pattern, group.text)) continue;
    for (const index of group.indices) setBit(result, index);
  }
  return result;
}

function prefixBits(
  pattern: string,
  segments: PathSegment[],
  groups: SegmentGroup[],
  cache: MatchCache,
): { bits: Bits; ends: Array<Uint8Array | undefined> } {
  const bits = new Uint32Array(words(segments.length));
  const ends: Array<Uint8Array | undefined> = new Array(segments.length);
  for (const group of groups) {
    const found = prefixMatch(cache, pattern, group.text);
    let any = false;
    for (let i = 0; i < found.length; i++)
      if (found[i]) {
        any = true;
        break;
      }
    if (!any) continue;
    for (const index of group.indices) {
      setBit(bits, index);
      ends[index] = found;
    }
  }
  return { bits, ends };
}

/** Precompute one chunk's possible ends at every path-segment start. */
export function segmentMatches(
  chunk: string,
  segments: PathSegment[],
  groups: SegmentGroup[],
  allowPrefix: boolean,
  cache: MatchCache,
): Array<number[] | undefined> {
  const result: Array<number[] | undefined> = new Array(segments.length);
  if (chunk === "") {
    for (let i = 0; i < segments.length; i++) result[i] = [segments[i]?.start ?? 0];
    return result;
  }
  const patterns = chunk.split("/");
  const last = patterns.length - 1;
  const trailing = chunk.endsWith("/");
  let valid: Bits;
  let prefixEnds: Array<Uint8Array | undefined> = [];
  if (trailing && (patterns[last] as string) === "") {
    valid = allBits(segments.length);
  } else if (allowPrefix) {
    const prefix = prefixBits(patterns[last] as string, segments, groups, cache);
    valid = prefix.bits;
    prefixEnds = prefix.ends;
  } else {
    valid = fullBits(patterns[last] as string, segments, groups, cache);
  }
  for (let j = last - 1; j >= 0; j--) {
    valid = andBits(fullBits(patterns[j] as string, segments, groups, cache), shiftRight(valid, 1));
  }
  for (let i = 0; i < segments.length; i++) {
    if (!hasBit(valid, i)) continue;
    const endSegment = segments[i + last];
    if (endSegment === undefined) continue;
    if (trailing) result[i] = [endSegment.start];
    else if (allowPrefix) {
      const ends = prefixEnds[i + last];
      if (ends === undefined) continue;
      const found: number[] = [];
      for (let end = 0; end < ends.length; end++) if (ends[end]) found.push(endSegment.start + end);
      if (found.length > 0) result[i] = found;
    } else result[i] = [endSegment.end];
  }
  return result;
}

/** Suffix sequence matches for a chunk whose last segment must match fully. */
export function sequenceMatches(
  chunk: string,
  segments: PathSegment[],
  groups: SegmentGroup[],
  cache: MatchCache,
): Array<Array<number[] | undefined>> {
  const patterns = chunk.split("/");
  const last = patterns.length - 1;
  const table: Array<Array<number[] | undefined>> = patterns.map(() => new Array(segments.length));
  let valid =
    (patterns[last] as string) === ""
      ? allBits(segments.length)
      : fullBits(patterns[last] as string, segments, groups, cache);
  for (let j = last; j >= 0; j--) {
    if (j < last)
      valid = andBits(
        fullBits(patterns[j] as string, segments, groups, cache),
        shiftRight(valid, 1),
      );
    const remaining = last - j;
    const row = table[j] as Array<number[] | undefined>;
    const nextRow = table[j + 1] as Array<number[] | undefined> | undefined;
    for (let i = 0; i < segments.length; i++) {
      if (!hasBit(valid, i)) continue;
      if (j < last) {
        row[i] = nextRow?.[i + 1];
        continue;
      }
      const endSegment = segments[i + remaining];
      if (endSegment === undefined) continue;
      row[i] = [(patterns[last] as string) === "" ? endSegment.start : endSegment.end];
    }
  }
  return table;
}
