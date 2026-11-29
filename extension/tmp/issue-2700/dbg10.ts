import { judge, WITHHELD_NAME } from "../../src/public-hygiene-push-source.ts";
import type { DenylistRead } from "../../src/public-denylist.ts";

const TERM = ["example", "private", "host"].join("-");
const ok: DenylistRead = {
  state: "ok",
  entries: [{ line: 2, kind: "literal", test: (t: string) => t.includes(TERM) }],
};
const absent: DenylistRead = { state: "absent" };
const unreadable: DenylistRead = { state: "unreadable", reason: "x" };

const cases: [string, string, DenylistRead][] = [
  ["short path", "/tmp/foo/work", ok],
  ["long absolute path", `/${"a".repeat(200)}/work`, ok],
  ["long abs absent-list", `/${"a".repeat(200)}/work`, absent],
  ["long abs unreadable-list", `/${"a".repeat(200)}/work`, unreadable],
  ["with term", `/tmp/${TERM}/x`, ok],
  ["empty", "   ", ok],
];
for (const [name, frag, deny] of cases) {
  const out = judge(frag, deny);
  console.log(
    `${name.padEnd(26)} len=${String(out.length).padStart(3)} withheld=${out === WITHHELD_NAME} ${JSON.stringify(out.slice(0, 60))}`,
  );
}
