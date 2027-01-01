#!/usr/bin/env bun
/**
 * lib/lean-fake-forge-cli — one offline `gh` and `glab`, run by the REAL forge adapter off PATH.
 *
 * `lean-fake-forge.ts` installs it under both names. The forge is one JSON file (`FAKE_FORGE`), so it
 * outlives a run and a repository clone: what a fresh container finds on the forge is what the last one
 * left. Every call is logged; one it does not know exits 9, so a new production call is seen.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { holdForge, saveForge } from "./fake-forge-lock.cjs";

const file = process.env.FAKE_FORGE as string;
const argv = process.argv.slice(2);
const line = argv.join(" ");
holdForge(file);
const f = JSON.parse(readFileSync(file, "utf8"));
// A client a loaded machine has slowed between its read and its write.
if (f.hold !== undefined) {
  writeFileSync(f.hold.marker, "");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, f.hold.ms);
}
const save = (): void => saveForge(file, f);
const die = (code: number, why: string): never => {
  console.error(why);
  process.exit(code);
};
const isGh = path.basename(process.env.FAKE_FORGE_AS ?? "gh") === "gh";
f.calls.push(`${isGh ? "gh" : "glab"} ${line}`);
save();

const bodyArg = (): string => {
  if (isGh) return readFileSync(argv[argv.indexOf("--body-file") + 1] as string, "utf8");
  const at = argv.findIndex((a) => a.startsWith("body="));
  const value = (argv[at] as string).slice("body=".length);
  // As glab documents it: only `-F` / `--field` reads a file behind `@`; `-f` sends the text.
  const reads = argv[at - 1] === "-F" || argv[at - 1] === "--field";
  return reads && value.startsWith("@") ? readFileSync(value.slice(1), "utf8") : value;
};
const post = (): void => {
  if (f.failComment) die(1, "HTTP 403: comment refused");
  f.comments.push(bodyArg());
  save();
  console.log(isGh ? "https://github.com/acme/widgets/issues/7#issuecomment-1" : "{}");
};
const addLabel = (name: string, target: string): void => {
  if (f.failLabel) die(1, "HTTP 403: label refused");
  f.labels[target] = [...new Set([...(f.labels[target] ?? []), name])];
  save();
  console.log("{}");
};
/** Every comment in the order it was written, the newest last: what somebody else wrote before this login's
 * own, its own, and what somebody else wrote after them. */
const thread = (): { id: string; body: string; own: boolean }[] =>
  [
    ...f.foreign.map((body: string) => ({ body, own: false })),
    ...f.comments.map((body: string) => ({ body, own: true })),
    ...(f.later ?? []).map((body: string) => ({ body, own: false })),
  ].map((c, i) => ({ id: String(i + 1), ...c }));
/** One GraphQL call: a page of who wrote what, newest last and without a body, or some bodies by id. */
const graphql = (): void => {
  if (f.failComments) die(1, "HTTP 502: comments unreadable");
  const field = (name: string): string | undefined =>
    argv.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
  if (f.noIssue) {
    console.log(JSON.stringify({ data: isGh ? { repository: null } : { project: null } }));
    return;
  }
  const ids = argv.filter((a) => a.startsWith("ids[]=")).map((a) => a.slice("ids[]=".length));
  if (ids.length > 0) {
    const nodes = ids.map((id) => ({ body: thread().find((c) => c.id === id)?.body }));
    console.log(JSON.stringify({ data: { nodes } }));
    return;
  }
  const before = thread().slice(0, Number(field("before") ?? f.comments.length + 1e9));
  const page = before.slice(-100);
  const pageInfo = {
    hasPreviousPage: before.length > page.length,
    startCursor: String(before.length - page.length),
  };
  const nodes = page.map(({ id, own }) =>
    isGh
      ? { id, viewerDidAuthor: own }
      : { id: `gid://gitlab/Note/${id}`, author: { username: own ? "bot" : "eve" } },
  );
  const data = isGh
    ? { repository: { issue: { comments: { nodes, pageInfo } } } }
    : { currentUser: { username: "bot" }, project: { issue: { notes: { nodes, pageInfo } } } };
  console.log(JSON.stringify({ data }));
};
const view = (target: string): void => {
  const labels = f.labels[target] ?? [];
  const at = { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" };
  if (isGh)
    console.log(
      JSON.stringify({
        number: 7,
        title: "t",
        body: f.body,
        state: f.closed ? "CLOSED" : "OPEN",
        url: "https://github.com/acme/widgets/issues/7",
        author: { login: "a" },
        labels: labels.map((name: string) => ({ name })),
        ...at,
      }),
    );
  else
    console.log(
      JSON.stringify({
        iid: 7,
        title: "t",
        description: f.body,
        state: f.closed ? "closed" : "opened",
        web_url: "https://gitlab.com/acme/widgets/-/issues/7",
        author: { username: "a" },
        labels,
      }),
    );
};

if (/^(issue|pr|mr) view \d+/.test(line)) {
  if (f.failView) die(1, "HTTP 502: cannot read");
  if (argv.includes("comments")) {
    if (f.failComments) die(1, "HTTP 502: comments unreadable");
    console.log(
      JSON.stringify({
        comments: thread().map(({ body, own }) => ({ body, viewerDidAuthor: own })),
      }),
    );
  } else view(argv[0] === "issue" ? "issue" : "pr");
} else if (/^issue close \d+/.test(line)) {
  f.closed = true;
  save();
  console.log("{}");
} else if (line.startsWith("issue comment ")) post();
else if (/^(issue|pr) edit \d+ --add-label /.test(line))
  addLabel(argv[argv.length - 1] as string, argv[0] as string);
else if (line.startsWith("label create ")) console.log("true");
else if (argv[0] === "api" && argv[1]?.startsWith("repos/")) console.log(String(!f.public));
else if (argv[0] === "api" && argv[1] === "graphql") graphql();
else if (line === "api user") console.log(JSON.stringify({ username: "bot" }));
else if (argv[0] === "api" && line.includes("/notes") && line.includes("POST")) post();
else if (argv[0] === "api" && line.includes("/notes")) {
  if (f.failComments) die(1, "HTTP 502: comments unreadable");
  const rows = thread().map(({ id, body, own }) => ({
    id: Number(id),
    body,
    author: { username: own ? "bot" : "eve" },
  }));
  const one = /\/notes\/(\d+)/.exec(line)?.[1];
  console.log(JSON.stringify(one === undefined ? rows : rows[Number(one) - 1]));
} else if (argv[0] === "api" && line.includes("/labels")) console.log("{}");
else if (argv[0] === "api" && line.includes("add_labels="))
  addLabel(
    (argv.find((a) => a.startsWith("add_labels=")) as string).slice("add_labels=".length),
    line.includes("merge_requests/") ? "pr" : "issue",
  );
else die(9, `fake forge: unknown call ${line}`);
