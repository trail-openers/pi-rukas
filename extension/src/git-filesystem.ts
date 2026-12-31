/**
 * git-filesystem — locate checkout metadata without executing git.
 *
 * Plan input hygiene must run before even a rev-parse. These helpers read the
 * same `.git` file/directory and bare-repository markers directly; they never
 * invoke a git executable or read git refs.
 */
import fs from "node:fs/promises";
import path from "node:path";

interface GitMetadata {
  root: string;
  commonDir: string;
}

type MetadataAt = { commonDir: string } | { invalid: true } | undefined;

async function withCommonDir(gitDir: string): Promise<string> {
  const raw = await fs.readFile(path.join(gitDir, "commondir"), "utf8").catch(() => "");
  const common = raw.trim();
  return common ? path.resolve(gitDir, common) : gitDir;
}

async function metadataAt(root: string): Promise<MetadataAt> {
  const dotgit = path.join(root, ".git");
  const stat = await fs.stat(dotgit).catch(() => undefined);
  if (stat?.isDirectory()) return { commonDir: await withCommonDir(dotgit) };
  if (stat?.isFile()) {
    const raw = await fs.readFile(dotgit, "utf8").catch(() => "");
    const match = /^gitdir:\s*(.+)$/m.exec(raw);
    const gitdir = match?.[1]?.trim();
    return gitdir
      ? { commonDir: await withCommonDir(path.resolve(root, gitdir)) }
      : { invalid: true };
  }
  if (stat) return { invalid: true };

  // A bare repository has no .git entry; recognise its git directory from disk.
  const head = await fs.stat(path.join(root, "HEAD")).catch(() => undefined);
  if (head?.isFile()) {
    const [objects, refs] = await Promise.all([
      fs.stat(path.join(root, "objects")).catch(() => undefined),
      fs.stat(path.join(root, "refs")).catch(() => undefined),
    ]);
    if (objects?.isDirectory() && refs?.isDirectory()) {
      return { commonDir: await withCommonDir(root) };
    }
  }
  return undefined;
}

async function findMetadata(start: string): Promise<GitMetadata | undefined> {
  let current = path.resolve(start);
  while (true) {
    const metadata = await metadataAt(current);
    if (metadata && "commonDir" in metadata) return { root: current, ...metadata };
    if (metadata) return undefined;
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/** Resolve a git common directory from checkout metadata without running git. */
export async function gitCommonDirFromFilesystem(repoRoot: string): Promise<string | undefined> {
  return (await findMetadata(repoRoot))?.commonDir;
}

/** Resolve the checkout root without git, falling back to the supplied cwd. */
export async function repoRootFromFilesystem(cwd: string): Promise<string> {
  return (await findMetadata(cwd))?.root ?? path.resolve(cwd);
}
