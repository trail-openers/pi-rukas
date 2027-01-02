/**
 * lean-direct-attempts-copy — asynchronous, cancellable scratch-tree copies.
 *
 * Cells share one provisioned template but never share writable bytes. The copy dereferences
 * provisioned links, as the original scratch-copy did, and uses bounded asynchronous file operations
 * so the cross-check wall can fire while a large tree is being copied.
 */
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rmdir,
  stat,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { execAbortError } from "./exec-cancel.ts";

const COPY_CHUNK_BYTES = 64 * 1024;

function codeOf(err: unknown): string | undefined {
  return (err as { code?: string }).code;
}

function check(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw execAbortError();
}

function missing(err: unknown): boolean {
  return codeOf(err) === "ENOENT";
}

/** The private clone's git dir when `template` is a worktree of that clone. */
async function worktreeGitDir(template: string): Promise<string | undefined> {
  let git: Awaited<ReturnType<typeof lstat>>;
  try {
    git = await lstat(path.join(template, ".git"));
  } catch (err) {
    if (missing(err)) return undefined;
    throw err;
  }
  if (!git.isFile()) return undefined;
  const main = path.join(`${template}.main`, ".git");
  if (!(await stat(main)).isDirectory())
    throw new Error(`worktree template has no private git metadata: ${template}`);
  return main;
}

/** Remove a tree without doing recursive filesystem work on the event-loop thread. */
export async function removeScratchCell(target: string, signal?: AbortSignal): Promise<void> {
  check(signal);
  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(target);
  } catch (err) {
    if (missing(err)) return;
    throw err;
  }
  check(signal);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    try {
      await unlink(target);
    } catch (err) {
      if (!missing(err)) throw err;
    }
    return;
  }
  // A copied directory may have been made read-only with its source mode; make it removable first.
  await chmod(target, 0o700);
  let entries: string[];
  try {
    entries = await readdir(target);
  } catch (err) {
    if (missing(err)) return;
    throw err;
  }
  for (const entry of entries) await removeScratchCell(path.join(target, entry), signal);
  check(signal);
  try {
    await rmdir(target);
  } catch (err) {
    if (!missing(err)) throw err;
  }
}

async function copyFile(
  source: string,
  destination: string,
  mode: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  const input = await open(source, "r");
  let output: Awaited<ReturnType<typeof open>> | undefined;
  try {
    check(signal);
    output = await open(destination, "w", mode);
    const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    for (;;) {
      check(signal);
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      check(signal);
      let written = 0;
      while (written < bytesRead) {
        const result = await output.write(buffer, written, bytesRead - written, null);
        if (result.bytesWritten === 0) throw new Error(`could not copy ${source}`);
        written += result.bytesWritten;
        check(signal);
      }
    }
  } finally {
    await input.close();
    if (output !== undefined) await output.close();
  }
  await chmod(destination, mode);
}

async function copyEntry(
  source: string,
  destination: string,
  signal: AbortSignal | undefined,
  ancestors: ReadonlySet<string>,
  omit: ReadonlySet<string>,
): Promise<void> {
  check(signal);
  if (omit.has(source)) return;
  // stat follows a provisioned symlink; the destination receives ordinary files and directories,
  // never a link that could write into another cell or into the provisioned tree.
  const st = await stat(source);
  check(signal);
  if (st.isDirectory()) {
    const real = await realpath(source);
    if (ancestors.has(real)) throw new Error(`symbolic-link cycle at ${source}`);
    const next = new Set(ancestors).add(real);
    // Keep the new directory writable while its children are copied; restore the source mode last.
    await mkdir(destination, { mode: st.mode | 0o700 });
    const entries = await readdir(source);
    for (const entry of entries) {
      await copyEntry(path.join(source, entry), path.join(destination, entry), signal, next, omit);
    }
    await chmod(destination, st.mode);
    return;
  }
  if (!st.isFile()) throw new Error(`unsupported scratch entry: ${source}`);
  await copyFile(source, destination, st.mode, signal);
}

/** Copy a provisioned template into a cell's own directory, stopping at the wall when supplied. */
export async function copyScratchCell(
  template: string,
  destination: string,
  signal?: AbortSignal,
): Promise<void> {
  const gitDir = await worktreeGitDir(template);
  await removeScratchCell(destination, signal);
  await mkdir(path.dirname(destination), { recursive: true });
  const omit = new Set<string>();
  if (gitDir !== undefined) omit.add(path.join(template, ".git"));
  await copyEntry(template, destination, signal, new Set<string>(), omit);
  if (gitDir !== undefined) {
    // A worktree's `.git` file names the template's administrative directory. Copy the private
    // clone's git dir instead, without its worktree registrations, so cells cannot share an index
    // or refs through that file.
    const cellGit = path.join(destination, ".git");
    await copyEntry(
      gitDir,
      cellGit,
      signal,
      new Set<string>(),
      new Set([path.join(gitDir, "worktrees")]),
    );
  }
}
