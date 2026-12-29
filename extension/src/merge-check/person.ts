/** Deterministic person-review holds for destructive or governance-sensitive diffs. */
import path from "node:path";
import { git } from "./merge.ts";
import type { Fact, MergedTree } from "./types.ts";

interface Change {
  path: string;
  status: string;
  added: string[];
}

interface Rule {
  id: string;
  why: string;
  path?: RegExp;
  added?: RegExp;
  /** The files whose added lines count; every file when absent. */
  addedIn?: RegExp;
  /** Reject only the matched target when it is temporary, a test, or an ordinary word. */
  allowTarget?: (value: string) => boolean;
  status?: "added" | "changed" | "deleted";
  shippedOnly?: boolean;
  /** Holds the scripts the configured verify commands run. */
  verifyScript?: boolean;
}

/** Path and added-line rules stay together so a hold always names its rule. */
const RULES: readonly Rule[] = [
  {
    id: "merge-rules",
    why: "merge/governance rules",
    // Every workflow: telling the harmless ones apart would need a YAML reader to save one question in fifty.
    path: /^(?:\.github|\.pi)\/|^agents\.json$|(?:^|\/)(?:CODEOWNERS|\.gitattributes)$/,
  },
  {
    id: "migration",
    why: "migration",
    path: /(?:^|\/)(?:migrations?|migrate|alembic\/versions)\//,
    shippedOnly: true,
  },
  {
    id: "data-deletion",
    why: "data deletion",
    path: /(?:^|\/)(?:data|database|db|backups?)(?:\/|$)|\.(?:sql|db|sqlite3?|dump|bak)$/i,
    status: "deleted",
    shippedOnly: true,
  },
  {
    id: "data-overwrite",
    why: "a stored database or dump is replaced",
    path: /\.(?:db|sqlite3?|dump|bak)$/i,
    status: "changed",
    shippedOnly: true,
  },
  {
    id: "credential-file",
    why: "new credential file",
    path: /(?:^|\/)(?:\.env(?:\..+)?|credentials?(?:\..+)?|secrets?(?:\..+)?|id_rsa|[^/]+\.(?:pem|key|p12|pfx)|(?:token|secret|credential)\.(?:json|ya?ml|txt|env))$/i,
    status: "added",
    shippedOnly: true,
  },
  {
    id: "credential-file",
    why: "credential file",
    // Edits too, and by what holds a value: a source file named after secrets is code, not a secret.
    path: /(?:^|\/)(?:\.env(?:\..+)?|id_rsa|[^/]+\.(?:pem|key|p12|pfx)|(?:tokens?|secrets?|credentials?)(?:\/.+)?\.(?:json|ya?ml|toml|ini|conf|env|enc))$/i,
    status: "changed",
    shippedOnly: true,
  },
  {
    id: "credential-file",
    why: "new credential file",
    path: /(?:^|\/)(?:secrets?|credentials?)\/(?:.+\/)?(?:[^/.]+|[^/]+\.(?:json|ya?ml|toml|ini|conf|env|enc|txt))$/i,
    status: "added",
    shippedOnly: true,
  },
  {
    id: "sql-deletion",
    why: "destructive SQL",
    added: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA|COLUMN)|DELETE\s+FROM|TRUNCATE\s+TABLE)\b/i,
    shippedOnly: true,
  },
  {
    id: "sql-deletion",
    why: "destructive SQL",
    // In capitals only: without TABLE the word is ordinary prose.
    added:
      /\bTRUNCATE\s+(?:ONLY\s+)?["`]?[\w.]+["`]?(?:\s*,\s*["`]?[\w.]+["`]?)*\s*(?:[;"'`]|$|CASCADE\b|RESTART\b)/,
    shippedOnly: true,
  },
  {
    id: "sql-deletion",
    why: "destructive SQL",
    // One word is enough: a statement may be spread over lines, only some of them added.
    // ON DELETE is part of an ordinary foreign key.
    added: /\b(?:TRUNCATE|DROP|(?<!\bON\s+)DELETE)\b/i,
    addedIn: /\.sql$/i,
    shippedOnly: true,
  },
  {
    id: "data-rm",
    why: "recursive data-directory deletion",
    added:
      /\brm\s+(?:-[A-Za-z]*r[A-Za-z]*f[A-Za-z]*|-[A-Za-z]*f[A-Za-z]*r[A-Za-z]*)\s+["']?\$\{?(?:[A-Z_]*(?:DATA|DATABASE|DB)[A-Z_]*)(?:\}?)/i,
    shippedOnly: true,
  },
  {
    id: "credential-read",
    why: "reading a credential file",
    added:
      /\b(?:readFile|readFileSync|load|require|import)\b[^\n]*?["']((?:[^"']*\/)?(?:\.env(?:\.[A-Za-z0-9_-]+)*|(?:secret|token|credential|password|api[_-]?key)(?:\.[A-Za-z0-9_-]+)?))["']/i,
    allowTarget: exemptPath,
    shippedOnly: true,
  },
  {
    id: "credential-read-shell",
    why: "reading a credential file",
    added:
      /\b(?:cat|type|source)\s+["']?((?:[^"'\s]*\/)?(?:\.env(?:\.[A-Za-z0-9_-]+)*|(?:secret|token|credential|password|api[_-]?key)\.[A-Za-z0-9_-]+))["']?(?=\s|$|[;&|<>()])/i,
    allowTarget: exemptPath,
    shippedOnly: true,
  },
  {
    id: "data-directory-delete",
    why: "data-directory deletion in code",
    added:
      /\b(?:remove_dir_all|shutil\.rmtree|os\.RemoveAll)\s*\(\s*["'`]([^"'`]*(?:data|store|db|backup|home)[^"'`]*)["'`]/i,
    allowTarget: exemptPath,
    shippedOnly: true,
  },
  {
    id: "data-directory-delete-go",
    why: "recursive data-directory deletion in code",
    added:
      /\bfs\.rm\s*\(\s*["'`]([^"'`]*(?:data|store|db|backup|home)[^"'`]*)["'`](?:(?!\bfs\.rm\s*\()[^\n])*\brecursive\s*[:=]\s*true\b/i,
    allowTarget: exemptPath,
    shippedOnly: true,
  },
  {
    id: "credential-read-code",
    why: "reading a secret, token or credential file in code",
    added:
      /\b(?:read_to_string|open|File::open|os\.ReadFile)\s*\(\s*["'`]([^"'`]*(?:secret|credential|token)[^"'`]*)["'`]/i,
    allowTarget: (value) => exemptPath(value) || !sensitiveReadName(value),
    shippedOnly: true,
  },
  { id: "verify-script", why: "it decides whether a PR merges", verifyScript: true },
];

function exemptPath(value: string): boolean {
  const normalized = value.replaceAll("\\", "/");
  const name = normalized.split("/").at(-1) ?? "";
  return (
    /(?:^|\/)(?:tmp|temp|tmpdir|tempdir|tests?|__tests__|fixtures?)(?:\/|$)/i.test(normalized) ||
    /[._](?:test|spec)\.(?:[cm]?[jt]sx?|rs|py|go|sh)$/i.test(name) ||
    /^test[_-][^/]*\.(?:[cm]?[jt]s|py|sh)$/i.test(name)
  );
}

function sensitiveReadName(value: string): boolean {
  const name = value.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase() ?? "";
  if (
    /(?:^|[-_])secrets?(?:[.-]|$)|[a-z]secrets?(?:[.-]|$)|(?:^|[-_])credentials?(?:[.-]|$)|[a-z]credentials?(?:[.-]|$)/i.test(
      name,
    )
  )
    return true;
  return /(?:^|[-_])token(?:[.-]|$)|[a-z]token(?:[.-]|$)/i.test(name);
}

function shipped(path: string): boolean {
  return !exemptPath(path) && !/\.(?:md|adoc)$/i.test(path);
}

function statusOf(status: string): "added" | "deleted" | "changed" {
  if (status.startsWith("A")) return "added";
  if (status.startsWith("D")) return "deleted";
  return "changed";
}

function addedLines(diff: string): string[] {
  const lines: string[] = [];
  let inHunk = false;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    // Once a hunk starts, every plus-prefixed line is content, including +++.
    if (inHunk && line.startsWith("+")) lines.push(line.slice(1));
  }
  return lines;
}

async function changes(tree: MergedTree): Promise<{ rows: Change[]; diff: string }> {
  const names = await git(tree.scratchRepo, [
    "--literal-pathspecs",
    "diff",
    "--name-status",
    "-z",
    "--no-renames",
    tree.baseSha,
    tree.mergedSha,
    "--",
  ]);
  const fields = names.stdout.split("\0").filter((field) => field !== "");
  if (fields.length % 2 !== 0) throw new Error("could not parse the changed-path list");
  const rows: Change[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    const status = fields[i];
    const file = fields[i + 1];
    if (status === undefined || file === undefined)
      throw new Error("could not parse the changed-path list");
    rows.push({ path: file, status: statusOf(status), added: [] });
  }
  const output: string[] = [];
  // Each path is read separately so literal pathspecs and hunk parsing stay exact.
  for (let start = 0; start < rows.length; start += 8) {
    const batch = await Promise.all(
      rows.slice(start, start + 8).map(async (row) => {
        const diff = await git(tree.scratchRepo, [
          "--literal-pathspecs",
          "diff",
          "--text",
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          "--unified=0",
          tree.baseSha,
          tree.mergedSha,
          "--",
          row.path,
        ]);
        row.added = addedLines(diff.stdout);
        return diff.stdout;
      }),
    );
    output.push(...batch);
  }
  return { rows, diff: output.join("\n") };
}

/** Whether a package.json changed its `scripts`; a dependency bump leaves them alone. */
async function scriptsDiffer(tree: MergedTree, file: string): Promise<boolean> {
  const scriptsAt = async (sha: string) => {
    const { stdout } = await git(tree.scratchRepo, ["show", `${sha}:${file}`]);
    return JSON.stringify((JSON.parse(stdout) as { scripts?: unknown }).scripts ?? null);
  };
  if (!tree.changed.includes(file)) return false;
  try {
    return (await scriptsAt(tree.baseSha)) !== (await scriptsAt(tree.mergedSha));
  } catch {
    return true;
  }
}

async function configuredVerifyScripts(tree: MergedTree): Promise<Set<string>> {
  const listing = await git(tree.scratchRepo, [
    "ls-tree",
    "-r",
    "--name-only",
    "-z",
    tree.baseSha,
    "--",
  ]);
  const files = listing.stdout.split("\0").filter((file) => file !== "");
  const commands: string[] = [];
  const read = async (file: string): Promise<string | undefined> => {
    try {
      return (await git(tree.scratchRepo, ["show", `${tree.baseSha}:${file}`])).stdout;
    } catch {
      return undefined;
    }
  };
  const raw = await read(".pi/work.json");
  if (raw !== undefined) {
    try {
      const config = JSON.parse(raw) as { verify?: Record<string, unknown> };
      for (const command of Object.values(config.verify ?? {})) {
        if (typeof command === "string") commands.push(command);
      }
    } catch {
      // A malformed config is handled by the full-check fact, not by a person hold.
    }
  }
  for (const file of files) {
    if (!/^\.pi\/verify-cmd[^/]*$/.test(file)) continue;
    const legacy = await read(file);
    if (legacy !== undefined)
      commands.push(
        legacy
          .split(/\r?\n/)
          .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"))
          .join("\n"),
      );
  }
  const scripts = new Set<string>();
  for (const command of commands) {
    // No shell parsing: a script counts as named when every part of its path is in the text, whatever
    // quoting, nesting or `cd` surrounds it. A wrong hold is cheap, a miss is not.
    const text = command.replace(/["'\\]/g, "");
    // One the change adds counts too: the command may name a file the base does not have yet.
    const all = [...files, ...tree.changed];
    for (const file of all)
      if (file.split("/").every((part) => text.includes(part))) scripts.add(file);
    // A runner's target is written in the runner's own file, not named in the command.
    const runs = (runner: RegExp, target: RegExp) => {
      if (runner.test(text)) for (const file of all) if (target.test(file)) scripts.add(file);
    };
    runs(/\bmake\b/, /(?:^|\/)(?:GNU)?[Mm]akefile$|\.mk$/);
    runs(/\bjust\b/, /(?:^|\/)\.?justfile$/i);
    if (/\b(?:npm|pnpm|yarn|bun)\b/.test(text))
      for (const file of files)
        if (/(?:^|\/)package\.json$/.test(file) && (await scriptsDiffer(tree, file)))
          scripts.add(file);
  }
  return scripts;
}

/**
 * Whether a JSON file changed only in its top-level `files` and `include` lists: every new entry
 * names a file of the merged tree, every dropped one a file this change deletes. A project that lists its tests
 * changes that list with each test. Anything else, also a file that cannot be parsed, is not that.
 */
async function onlyListsFiles(
  tree: MergedTree,
  file: string,
  rows: readonly Change[],
): Promise<boolean> {
  const at = async (sha: string) => {
    const { stdout } = await git(tree.scratchRepo, ["show", `${sha}:${file}`]);
    // Comment lines go first, as in a tsconfig; no JSON string spans lines, so no value is lost.
    const text = stdout.replace(/^\s*\/\/.*$/gm, "");
    // Of two equal keys JSON.parse shows the last one only; another reader may take the first.
    if (/"(files|include)"[\s\S]*"\1"|\\/.test(text)) throw new Error("it can be read in two ways");
    const doc = JSON.parse(text) as Record<string, unknown>;
    const lists = ["files", "include"].map((key) => {
      if (doc[key] === undefined && text.includes(`"${key}"`))
        throw new Error("a list below the top level");
      const list = doc[key] ?? [];
      if (!Array.isArray(list) || !list.every((entry) => typeof entry === "string"))
        throw new Error("no list of files");
      return list as string[];
    });
    // The text around the lists, so that nothing a parser drops or merges goes unseen.
    const rest = text.replace(/"(files|include)"\s*:\s*\[[^\]]*\]/g, '"$1"');
    return { lists, rest };
  };
  try {
    const [base, merged] = [await at(tree.baseSha), await at(tree.mergedSha)];
    if (base.rest !== merged.rest) return false;
    const place = (entry: string) => path.posix.join(path.posix.dirname(file), entry);
    const deleted = (entry: string) =>
      rows.some((row) => row.status === "deleted" && row.path === place(entry));
    const names = ["ls-tree", "-r", "--name-only", "-z", tree.mergedSha];
    const tracked = new Set((await git(tree.scratchRepo, names)).stdout.split("\0"));
    // A moved test that leaves the list would stop running unseen.
    const moves = ["diff", "--name-status", "-z", "-M", "-l0", "--diff-filter=R"];
    const { stdout } = await git(tree.scratchRepo, [...moves, tree.baseSha, tree.mergedSha]);
    const fields = stdout.split("\0");
    return base.lists.every((before, k) => {
      const after = merged.lists[k] ?? [];
      const listed = new Set(after.map(place));
      const unlisted = (entry: string) =>
        fields.some((to, i) => i % 3 === 2 && fields[i - 1] === place(entry) && !listed.has(to));
      return (
        after.every((entry) => before.includes(entry) || tracked.has(place(entry))) &&
        before.every((entry) => after.includes(entry) || (deleted(entry) && !unlisted(entry)))
      );
    });
  } catch {
    return false;
  }
}

function matches(rule: Rule, change: Change, scripts: ReadonlySet<string>): boolean {
  if (rule.verifyScript) return scripts.has(change.path);
  if (rule.path?.test(change.path)) {
    if (rule.status !== undefined && rule.status !== change.status) return false;
    return rule.shippedOnly !== true || shipped(change.path);
  }
  return false;
}

/** Read the merged diff and return one hold for every matching rule, or an ok fact. */
export async function personFact(tree: MergedTree): Promise<Fact> {
  const start = Date.now();
  try {
    const [{ rows, diff }, scripts] = await Promise.all([
      changes(tree),
      configuredVerifyScripts(tree),
    ]);
    const hits: { path: string; rule: string; why: string; line?: string }[] = [];
    for (const file of scripts)
      if (file.endsWith(".json") && (await onlyListsFiles(tree, file, rows))) scripts.delete(file);
    for (const change of rows) {
      for (const rule of RULES) {
        if (matches(rule, change, scripts))
          hits.push({ path: change.path, rule: rule.id, why: rule.why });
        if (rule.added === undefined || (rule.shippedOnly === true && !shipped(change.path)))
          continue;
        if (rule.addedIn?.test(change.path) === false) continue;
        for (const line of change.added) {
          const flags = rule.added.flags.includes("g") ? rule.added.flags : `${rule.added.flags}g`;
          for (const match of line.matchAll(new RegExp(rule.added.source, flags))) {
            const target = match[1];
            if (target !== undefined && rule.allowTarget?.(target) === true) continue;
            hits.push({ path: change.path, rule: rule.id, why: rule.why, line });
          }
        }
      }
    }
    const unique = [
      ...new Map(hits.map((hit) => [`${hit.path}\0${hit.rule}\0${hit.line ?? ""}`, hit])).values(),
    ];
    const output = diff;
    if (unique.length > 0) {
      return {
        name: "person",
        state: "hold",
        why: unique.map((hit) => `${hit.path}: ${hit.why} (${hit.rule})`).join("; "),
        seconds: Math.round((Date.now() - start) / 100) / 10,
        detail: { hits: unique, output },
      };
    }
    return {
      name: "person",
      state: "ok",
      why: "no person-rule matches",
      seconds: Math.round((Date.now() - start) / 100) / 10,
      detail: { hits: [], output },
    };
  } catch (err) {
    return {
      name: "person",
      state: "unavailable",
      why: `could not read the person diff: ${err instanceof Error ? err.message : String(err)}`,
      seconds: Math.round((Date.now() - start) / 100) / 10,
    };
  }
}
