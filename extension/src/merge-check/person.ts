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
  /** Reject only the matched target when it is temporary, a test, or an ordinary word. */
  allowTarget?: (value: string) => boolean;
  status?: "added" | "deleted";
  shippedOnly?: boolean;
  /** Holds the files found to decide a merge: the verify scripts and the workflows that check a PR. */
  deciding?: boolean;
}

/** Path and added-line rules stay together so a hold always names its rule. */
const RULES: readonly Rule[] = [
  {
    id: "merge-rules",
    why: "merge/governance rules",
    // Workflows are judged on their own (`decidingWorkflows`): most of them decide no merge.
    path: /^\.pi\/|^\.github\/(?!workflows\/)|^agents\.json$|(?:^|\/)(?:CODEOWNERS|\.gitattributes)$/,
  },
  {
    id: "migration",
    why: "migration",
    path: /(?:^|\/)(?:migrations?|alembic\/versions)\//,
    shippedOnly: true,
  },
  {
    id: "data-deletion",
    why: "data deletion",
    path: /(?:^|\/)(?:data|database|db|backups?)(?:\/|$)|\.(?:sql|sqlite3?|dump|bak)$/i,
    status: "deleted",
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
    id: "sql-deletion",
    why: "destructive SQL",
    added: /\b(?:DROP\s+TABLE|DELETE\s+FROM|TRUNCATE\s+TABLE|DROP\s+DATABASE)\b/i,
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
  { id: "verify-script", why: "it decides whether a PR merges", deciding: true },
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
  return !exemptPath(path) && !/\.(?:md|txt|adoc)$/i.test(path);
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
    for (const file of files)
      if (file.split("/").every((part) => text.includes(part))) scripts.add(file);
  }
  return scripts;
}

/** A workflow whose result a merge waits for: it runs for PRs, or another workflow calls it. */
const CHECKS_PRS = /\b(?:pull_request|merge_group|workflow_call)\b/;
/** A workflow that holds credentials or may write: any changed step of it could use them. */
const HOLDS_RIGHTS =
  /\bsecrets\b|:\s*["']?write\b|\bwrite-all\b|\bpull_request_target\b|\bworkflow_run\b|\benvironment\s*:|GITHUB_TOKEN|github\.token/i;

/** The changed workflows a person is asked about, read whole on both sides of the change. */
async function decidingWorkflows(tree: MergedTree, rows: readonly Change[]): Promise<string[]> {
  const show = async (sha: string, file: string) =>
    (await git(tree.scratchRepo, ["show", `${sha}:${file}`])).stdout;
  const deciding: string[] = [];
  for (const row of rows) {
    if (!row.path.startsWith(".github/workflows/")) continue;
    const before = row.status === "added" ? "" : await show(tree.baseSha, row.path);
    const after = row.status === "deleted" ? "" : await show(tree.mergedSha, row.path);
    // Without its own `permissions` a workflow gets the repository's default rights, which may write.
    const defaultRights = row.status !== "deleted" && !/^permissions\s*:/m.test(after);
    if (CHECKS_PRS.test(before) || HOLDS_RIGHTS.test(`${before}\n${after}`) || defaultRights)
      deciding.push(row.path);
  }
  return deciding;
}

function matches(rule: Rule, change: Change, scripts: ReadonlySet<string>): boolean {
  if (rule.deciding) return scripts.has(change.path);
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
    for (const file of await decidingWorkflows(tree, rows)) scripts.add(file);
    const hits: { path: string; rule: string; why: string; line?: string }[] = [];
    for (const change of rows) {
      for (const rule of RULES) {
        if (matches(rule, change, scripts))
          hits.push({ path: change.path, rule: rule.id, why: rule.why });
        if (rule.added === undefined || (rule.shippedOnly === true && !shipped(change.path)))
          continue;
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
