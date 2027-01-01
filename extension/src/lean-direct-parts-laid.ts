/**
 * lean-direct-parts-laid — the files of a plant tree the judge of a Rust break writes
 * (`lean-direct-parts-judge.ts`): each file's bytes at the head, and its laid copy, the head with the
 * probes of its package laid in.
 *
 * A probe is only ever INSERTED, at a place named in the head's bytes, so every place of the head has
 * one place in the laid copy. A break is found in the head's bytes, where it is once, and moved to
 * its place in the laid copy: a probe that repeats the text to break never takes the break, nor makes
 * it look twice. No text is put in with `String.replace`, so a `$&` in a probe stays as written.
 *
 * A file the head does not hold is removed when its package is done, never left empty.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

interface LaidFile {
  /** The head's bytes, or `undefined` when the head has no such file. */
  head: string | undefined;
  laid: string;
  /** What was inserted, at which offset of the head's bytes. */
  ins: { at: number; len: number }[];
}

export class Laid {
  private readonly files = new Map<string, LaidFile>();
  constructor(private readonly tree: string) {}

  /** The file's absolute path, when it is a regular file (or absent) inside the tree. */
  abs(rel: string): string | undefined {
    const abs = path.resolve(this.tree, rel);
    const top = realpathSync(this.tree);
    mkdirSync(path.dirname(abs), { recursive: true });
    const dir = realpathSync(path.dirname(abs));
    if (dir !== top && !dir.startsWith(`${top}${path.sep}`)) return undefined;
    try {
      return lstatSync(abs).isFile() ? abs : undefined;
    } catch {
      return abs;
    }
  }

  private file(rel: string): LaidFile | undefined {
    const had = this.files.get(rel);
    if (had !== undefined) return had;
    const abs = this.abs(rel);
    if (abs === undefined) return undefined;
    let head: string | undefined;
    try {
      head = readFileSync(abs, "utf8");
    } catch {
      head = undefined;
    }
    const f = { head, laid: head ?? "", ins: [] };
    this.files.set(rel, f);
    return f;
  }

  /** The laid copy of `rel` (`""` for a file the head has not), read from the head the first time. */
  get(rel: string): string | undefined {
    return this.file(rel)?.laid;
  }

  /** The head's bytes of `rel`, `""` when the head has no such file. */
  headOf(rel: string): string | undefined {
    const f = this.file(rel);
    return f === undefined ? undefined : (f.head ?? "");
  }

  /** The offset in the laid copy of the head's offset `at`: after every insert at or before it. */
  private laidAt(f: LaidFile, at: number): number {
    return at + f.ins.filter((i) => i.at <= at).reduce((n, i) => n + i.len, 0);
  }

  /** Lay `text` in `rel` at the head's offset `at` (at the end, on a line of its own), and write it. */
  insert(rel: string, at: number, text: string): void {
    const f = this.file(rel);
    if (f === undefined) return;
    const k = this.laidAt(f, at);
    const end = at >= (f.head ?? "").length;
    const lead = end && k > 0 && f.laid[k - 1] !== "\n" ? "\n" : "";
    f.laid = `${f.laid.slice(0, k)}${lead}${text}${f.laid.slice(k)}`;
    f.ins.push({ at, len: lead.length + text.length });
    this.write(rel, f.laid);
  }

  /** Set the whole laid copy of `rel` (a file no probe is laid in), and write it. */
  lay(rel: string, text: string): void {
    const f = this.file(rel);
    if (f === undefined) return;
    f.laid = text;
    f.ins = [];
    this.write(rel, text);
  }

  /** The laid copy of `rel` with `old`, found once in the head's bytes, made `next`; or why not. */
  broken(rel: string, old: string, next: string): { text: string } | string {
    const f = this.file(rel);
    const head = f?.head;
    if (f === undefined || head === undefined || head.split(old).length !== 2)
      return "the text to break is not once in its file";
    const at = head.indexOf(old);
    if (f.ins.some((i) => i.at > at && i.at < at + old.length))
      return "a probe is laid inside the text to break";
    const k = this.laidAt(f, at);
    return { text: `${f.laid.slice(0, k)}${next}${f.laid.slice(k + old.length)}` };
  }

  /** Write `text` in `rel`'s place for one run; the laid copy stays as it was. */
  write(rel: string, text: string): void {
    const abs = this.abs(rel);
    if (abs !== undefined) writeFileSync(abs, text);
  }

  /** Put the head back in each of `rels` (remove a file the head has not), and forget it. */
  restore(rels: Iterable<string>): void {
    for (const rel of [...rels]) {
      const f = this.files.get(rel);
      const abs = f === undefined ? undefined : this.abs(rel);
      this.files.delete(rel);
      if (f === undefined || abs === undefined) continue;
      if (f.head === undefined) rmSync(abs, { force: true });
      else writeFileSync(abs, f.head);
    }
  }

  /** The head back in every file, at the close. */
  close(): void {
    this.restore(this.files.keys());
  }
}
