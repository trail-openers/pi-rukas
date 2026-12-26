/**
 * lean/specify-capture — CAPTURE, the one read of the child's bytes.
 *
 * The normaliser keeps exactly one thing from the child's worktree: the bytes of each file it keeps, held in
 * memory. Those are the bytes it validated, which is what this module is for.
 *
 * `fileProblem` is a fact about a NAME, and a name can be swapped between that check and this read — the
 * child submits its path from its own side of the step, so it has a window. Nothing here re-resolves a path:
 *
 *   - one `openSync` with `O_RDONLY | O_NOFOLLOW` pins the inode, so a symlink swapped in later is a refusal,
 *     not a read of wherever it points;
 *   - `fstat` on that fd must see a REGULAR file with `nlink === 1` — the hard-link check lives here as well
 *     as in `fileProblem` because `lstat` ran before the swap and this is the only look a post-swap link
 *     gets (`lstat` sees a hard link as an ordinary file and `realpath` stays inside the tree);
 *   - the whole file is read from that descriptor, never by name;
 *   - `fstat` again on the same fd must agree with the first — same `ino`, `size`, `mtimeMs` — or what was
 *     read was not one file the whole time.
 *
 * A file failing any of it is DROPPED with its reason, like every other failed check on a row: the row
 * leaves, its criterion goes uncovered, and the step reports a verdict about the child's work rather than an
 * infrastructure fault.
 */
import { constants as fsConstants } from "node:fs";
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/** The identity of an open file, enough to notice it changed under us. */
interface Stamp {
  ino: number;
  size: number;
  mtimeMs: number;
}

function stampOf(st: { ino: number | bigint; size: number | bigint; mtimeMs: number }): Stamp {
  return { ino: Number(st.ino), size: Number(st.size), mtimeMs: st.mtimeMs };
}

function sameStamp(a: Stamp, b: Stamp): boolean {
  return a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/** The largest file either step reads into memory; a bigger one is refused, not read. */
export const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;

/** The most bytes one capture holds across all its files: each file is bounded, and this bounds the sum. */
const MAX_CAPTURE_TOTAL_BYTES = 64 * 1024 * 1024;

/**
 * The aggregate ceiling a capture runs under. `admit` takes a file's size and says whether it fits; the first
 * that does not stops the capture for good. Stopping rather than skipping keeps the rule "the capture ends once the
 * total reaches the ceiling", where a smaller file behind a large one would otherwise slip in.
 */
export class CaptureBudget {
  private readonly ceiling: number;
  private used = 0;
  private full = false;

  constructor(ceiling: number = MAX_CAPTURE_TOTAL_BYTES) {
    this.ceiling = ceiling;
  }

  /** True once the capture has stopped: a further file is refused without being read. */
  get stopped(): boolean {
    return this.full;
  }

  /** Why a refused file was not captured. */
  get why(): string {
    return `the capture reached its ${this.ceiling}-byte aggregate ceiling`;
  }

  /** Account for a file of `size` bytes; false when it is refused, and the capture stops. */
  admit(size: number): boolean {
    if (!this.full && this.used + size <= this.ceiling) {
      this.used += size;
      return true;
    }
    this.full = true;
    return false;
  }
}

/** One file's bytes and executable bit, or the reason this file cannot be captured. */
type OneRead = { bytes: Buffer; exec: boolean } | { why: string };

/**
 * Read one file through a single descriptor, or say why it cannot.
 *
 * `build` reads the developer's files through this too, so the rules are the same for every captured byte in
 * the step family: a refusal is a verdict on the child's file (the caller drops it and says why), never an
 * exception.
 */
export function readOneDescriptor(abs: string, opts: { empty?: boolean } = {}): OneRead {
  let fd: number;
  try {
    fd = openSync(abs, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  } catch (err) {
    return { why: `could not be opened: ${(err as Error).message}` };
  }
  try {
    let first: ReturnType<typeof fstatSync>;
    try {
      first = fstatSync(fd);
    } catch (err) {
      return { why: `could not be stat'd: ${(err as Error).message}` };
    }
    if (!first.isFile()) return { why: "is not a regular file" };
    if (first.nlink !== 1)
      return { why: `has ${first.nlink} hard links — not a file of this worktree` };
    // Zero bytes is never a test: a frozen empty file hashes to the empty digest and passes as a test that
    // tests nothing. A build may keep one (`empty`): a package marker is an empty file by convention.
    if (first.size === 0 && opts.empty !== true) return { why: "is empty" };
    if (first.size > MAX_CAPTURE_BYTES)
      return { why: `is ${first.size} bytes, over the ${MAX_CAPTURE_BYTES}-byte capture ceiling` };

    const before = stampOf(first);
    const bytes = Buffer.allocUnsafe(first.size);
    let off = 0;
    while (off < bytes.length) {
      const n = readSync(fd, bytes, off, bytes.length - off, off);
      if (n <= 0) return { why: `ended at ${off} of ${bytes.length} bytes` };
      off += n;
    }

    let after: ReturnType<typeof fstatSync>;
    try {
      after = fstatSync(fd);
    } catch (err) {
      return { why: `could not be re-stat'd: ${(err as Error).message}` };
    }
    const later = stampOf(after);
    if (!sameStamp(before, later))
      return {
        why: `changed while it was read (${JSON.stringify(before)} → ${JSON.stringify(later)})`,
      };
    return { bytes, exec: (first.mode & 0o111) !== 0 };
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* already closed; there is nothing left to clean up */
    }
  }
}
