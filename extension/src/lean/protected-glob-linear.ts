/**
 * lean/protected-glob-linear — the non-regex half of protected-globs.ts.
 *
 * The entry arrives normalised by the caller. Atoms have the same joins as the
 * regex compiler: a normal segment cannot cross `/`, a doublestar consumes
 * whole `segment/` units, and a zero-unit doublestar can fuse adjacent normal
 * segments. The walker keeps that fused spelling while memoising states, so it
 * preserves the compatibility arm's behaviour without compiling a path regex.
 */
type LinearAtom = { kind: "normal"; value: string } | { kind: "depth" | "slash" | "under" };

/** Translate the segment joins into atoms; `entry` is already normalised. */
function atomsFor(entry: string): LinearAtom[] {
  const trailing = entry.endsWith("/");
  const segments = (trailing ? entry.slice(0, -1) : entry).split("/");
  const atoms: LinearAtom[] = [];
  if (segments.length === 1) atoms.push({ kind: "depth" });
  let previous: string | null = null;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i] as string;
    if (segment === "**") {
      if (i === segments.length - 1 && !trailing) {
        if (previous !== null) atoms.push({ kind: "slash" });
        atoms.push({ kind: "under" });
      } else atoms.push({ kind: "depth" });
    } else {
      if (previous !== null && previous !== "**") atoms.push({ kind: "slash" });
      atoms.push({ kind: "normal", value: segment });
    }
    previous = segment;
  }
  if (trailing) atoms.push({ kind: "slash" }, { kind: "under" });
  return atoms;
}

/**
 * Match a normal segment with the usual two-pointer glob walk. `prefix` asks
 * for any matching prefix (a following non-zero doublestar can consume the
 * rest); otherwise the whole text must match. A star backtracks only to its
 * most recent position, never into a regex or a substring search.
 */
function wildcardMatches(pattern: string, text: string, prefix: boolean): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let starText = 0;
  while (true) {
    if (p === pattern.length) {
      if (prefix || t === text.length) return true;
      if (star < 0 || starText >= text.length) return false;
      p = star + 1;
      t = ++starText;
      continue;
    }
    if (t === text.length) {
      while (p < pattern.length && pattern[p] === "*") p++;
      return p === pattern.length;
    }
    const pc = pattern[p] as string;
    if (pc === "*") {
      if (prefix && p + 1 === pattern.length) return true;
      star = p++;
      starText = t;
    } else if (pc === "?" || pc === text[t]) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++starText;
    } else return false;
  }
}

/** Match a normalised entry against a path within the shared OS-limit guard. */
export function linearProtectedGlobMatches(entry: string, file: string): boolean {
  const atoms = atomsFor(entry);
  const starts = [0];
  const ends: number[] = [];
  for (let i = 0; i < file.length; i++) {
    if (file[i] === "/") {
      ends.push(i);
      starts.push(i + 1);
    }
  }
  ends.push(file.length);
  const texts = starts.map((start, i) => file.slice(start, ends[i]));

  // Fused normal segments are interned so memo keys stay numeric. Null is the
  // no-active-segment state; each other id denotes one fused pattern spelling.
  const fusedIds = new Map<string, number>();
  let nextFusedId = 1;
  const idFor = (fused: string | null): number => {
    if (fused === null) return 0;
    const known = fusedIds.get(fused);
    if (known !== undefined) return known;
    const id = nextFusedId++;
    fusedIds.set(fused, id);
    return id;
  };
  const memo = new Map<number, Map<number, Map<number, boolean>>>();
  const anyMemo = new Map<number, Map<number, boolean>>();

  function walk(
    atomIndex: number,
    pathIndex: number,
    fused: string | null,
    fusedId: number,
  ): boolean {
    const known = memo.get(atomIndex)?.get(pathIndex)?.get(fusedId);
    if (known !== undefined) return known;
    let result = false;
    const atom = atoms[atomIndex];
    const start = starts[pathIndex] as number;
    const end = ends[pathIndex] as number;
    if (atom === undefined) {
      result =
        fused === null
          ? start === file.length
          : end === file.length && wildcardMatches(fused, texts[pathIndex] as string, false);
    } else if (atom.kind === "normal") {
      const next = fused === null ? atom.value : fused + atom.value;
      result = walk(atomIndex + 1, pathIndex, next, idFor(next));
    } else if (atom.kind === "slash") {
      if (end < file.length) {
        if (fused === null) {
          // With no normal segment to fuse, the doublestar's zero-unit path
          // still needs an empty segment before this literal slash.
          result = start === end && walk(atomIndex + 1, pathIndex + 1, null, 0);
        } else {
          result =
            wildcardMatches(fused, texts[pathIndex] as string, false) &&
            walk(atomIndex + 1, pathIndex + 1, null, 0);
        }
      }
    } else if (atom.kind === "under") {
      result = fused === null && start < file.length && !file.slice(start).includes("\n");
    } else if (fused === null) {
      // A doublestar with no preceding normal segment can take zero units or
      // any positive number. anyFrom memoises the positive-number suffix.
      result = walk(atomIndex + 1, pathIndex, null, 0) || anyFrom(atomIndex + 1, pathIndex + 1);
    } else {
      // Zero units fuse with the next normal segment. Positive units need only
      // a matching prefix: the doublestar consumes the rest of this segment and
      // as many whole following segments as the chosen endpoint requires.
      result = walk(atomIndex + 1, pathIndex, fused, fusedId);
      if (!result && wildcardMatches(fused, texts[pathIndex] as string, true))
        result = anyFrom(atomIndex + 1, pathIndex + 1);
    }

    let paths = memo.get(atomIndex);
    if (paths === undefined) {
      paths = new Map();
      memo.set(atomIndex, paths);
    }
    let fusedStates = paths.get(pathIndex);
    if (fusedStates === undefined) {
      fusedStates = new Map();
      paths.set(pathIndex, fusedStates);
    }
    fusedStates.set(fusedId, result);
    return result;
  }

  /** Whether any path segment at or after `pathIndex` starts a successful null state. */
  function anyFrom(atomIndex: number, pathIndex: number): boolean {
    if (pathIndex >= starts.length) return false;
    const known = anyMemo.get(atomIndex)?.get(pathIndex);
    if (known !== undefined) return known;
    const result = walk(atomIndex, pathIndex, null, 0) || anyFrom(atomIndex, pathIndex + 1);
    let paths = anyMemo.get(atomIndex);
    if (paths === undefined) {
      paths = new Map();
      anyMemo.set(atomIndex, paths);
    }
    paths.set(pathIndex, result);
    return result;
  }

  return walk(0, 0, null, 0);
}
