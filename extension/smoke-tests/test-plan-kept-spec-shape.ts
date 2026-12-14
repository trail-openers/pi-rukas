#!/usr/bin/env bun
/**
 * A kept file whose bytes are no kept spec is put back, not removed.
 *
 * `claimKeptSpec` renames a kept file away before it reads it, and removes the claimed
 * copy whenever it does not return those bytes. That is right for a filing that consumed
 * them and wrong for a file the shape check refuses: a row whose stored bytes are not a
 * kept spec can never be filed by anybody, and nothing else in the directory removes it,
 * so a refusal that deletes it is the last copy of a filing's drafted text going missing.
 * The rename is undone for these, the way it already was for a title collision.
 *
 * The rows go arm by arm because the shape check is one `if` over four shapes: a fix that
 * restored only one of them would satisfy a single "corrupt file" row. The three
 * shared-check arms fall to one mutant (the `rm` of a shape-failing copy) and the arm that
 * throws on parse falls to the read that feeds the check; each is still its own row.
 *
 * The claim is driven directly because it is the seam that decides whether a refusal costs
 * the bytes. Reaching it through the confirm needs a cached dry run, which is the cache's
 * own answer and a different row's subject.
 */
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmVerbatim } from "../src/plan-confirm.ts";
import type { Forge } from "../src/forge.ts";
import {
  claimKeptSpec,
  CLAIM_PREFIX,
  findKeptSpec,
  keptSlug,
  keptSpecDir,
} from "../src/plan-kept-spec.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { type PlanDriverInput, classifyPlanType, planTitle } from "../src/plan-types.ts";
import { installOfflineVipuneStub } from "./plan-test-stubs.ts";

installOfflineVipuneStub();

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

const DESC = "add a kept-spec rerun gate to the plan filing seam in extension";

/** The title the scan keys on — and the title every refused row below declines to carry. */
function expectedTitle(): string {
  return planTitle(DESC, classifyPlanType(DESC, undefined));
}

async function scratch(): Promise<string> {
  return mkdtemp(`${tmpdir()}/plan-kept-shape-`);
}

/** A kept row written by name, so the directory's contents are a fixture fact. */
async function writeRowByName(repo: string, suffix: string, bytes: string): Promise<string> {
  const dir = keptSpecDir(repo);
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${keptSlug(expectedTitle())}-${suffix}.json`);
  await writeFile(file, bytes);
  return file;
}

const ARMS: { label: string; bytes: string }[] = [
  { label: "v is not 1", bytes: JSON.stringify({ v: 2, title: "t", spec: "s", writtenAt: 1 }) },
  { label: "spec is not a string", bytes: JSON.stringify({ v: 1, title: "t", spec: 7, writtenAt: 1 }) },
  { label: "title is not a string", bytes: JSON.stringify({ v: 1, title: 7, spec: "s", writtenAt: 1 }) },
  { label: "the bytes do not parse", bytes: "kept-spec-truncated-mid-write{" },
];

for (const arm of ARMS) {
  const repo = await scratch();
  const dir = keptSpecDir(repo);
  const file = await writeRowByName(repo, "corrupt", arm.bytes);
  const name = file.slice(file.lastIndexOf("/") + 1);
  const before = await readFile(file, "utf8");

  const kept = await claimKeptSpec(file, expectedTitle());
  assert(
    kept === undefined,
    `row: refused kept spec (${arm.label}) is not claimable (${JSON.stringify(kept)})`,
  );

  const names = await readdir(dir);
  assert(
    names.length === 1 && names[0] === name,
    `row: (${arm.label}) it is back under the name it had, with no claimed copy left behind (${names.join(", ")})`,
  );
  assert(
    names.includes(name) && (await readFile(join(dir, name), "utf8")) === before,
    `row: (${arm.label}) and the bytes that came back are the bytes that went in`,
  );

  // What the restore is for: a later scan still sees the directory holding this title's
  // rows, so the report's pointer is not a dead link — and the shape check still refuses to
  // hand the corrupt bytes to a filing as its source.
  const found = await findKeptSpec(repo, expectedTitle());
  assert(
    found === undefined,
    `row: (${arm.label}) a shape-failing row is never handed to a filing as its source (${String(found)})`,
  );
  assert(
    (await readdir(dir)).includes(name),
    `row: (${arm.label}) and the scan saw the row that is still there for a reader of the report`,
  );
  const again = await claimKeptSpec(file, expectedTitle());
  assert(
    again === undefined,
    `row: (${arm.label}) a second claim still refuses it (${JSON.stringify(again)})`,
  );
  assert(
    (await readdir(dir)).includes(name),
    `row: (${arm.label}) and the row is still there for a reader of the report`,
  );
}

{
  // A refused row is refused, not consumed — so the confirm of a title whose only kept row
  // is corrupt files nothing and still leaves the row on disk. A claim that rm'd it would
  // make the second confirm answer "nothing was kept", which is indistinguishable from
  // success except that the drafted text is gone.
  const repo = await scratch();
  const dir = keptSpecDir(repo);
  const name = `${keptSlug(expectedTitle())}-corrupt.json`;
  await writeRowByName(repo, "corrupt", JSON.stringify({ v: 1, title: "t", spec: 7, writtenAt: 1 }));
  const created: { title: string; body: string }[] = [];
  const forge = {
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      return Promise.resolve({ url: "https://github.com/t/t/issues/42", number: 42 });
    },
    issueComment: () => Promise.resolve("https://github.com/t/t/issues/42#note_1"),
    labelList: () => Promise.resolve({ names: ["auto-filed"], truncated: false }),
  } as unknown as Forge;
  setPlanForge(() => Promise.resolve(forge));

  const first = await confirmVerbatim(
    { head: "0".repeat(40), defaultBranch: "main", cacheDir: `${repo}/.plan-cache` } as never,
    { type: "feature", descriptor: DESC, keySha: "0".repeat(40) } as never,
    { descriptor: DESC, dryRun: false, reviewedDigest: "0".repeat(64) } as unknown as PlanDriverInput,
    repo,
    () => [],
  );
  const second = await confirmVerbatim(
    { head: "0".repeat(40), defaultBranch: "main", cacheDir: `${repo}/.plan-cache` } as never,
    { type: "feature", descriptor: DESC, keySha: "0".repeat(40) } as never,
    { descriptor: DESC, dryRun: false, reviewedDigest: "0".repeat(64) } as unknown as PlanDriverInput,
    repo,
    () => [],
  );
  setPlanForge(null);

  assert(
    created.length === 0,
    `row: a confirm of a title whose kept row is corrupt makes no create (${created.length})`,
  );
  assert(
    first.result === undefined || first.result.issueUrl === undefined,
    `row: and the first confirm filed nothing (${String(first.result?.issueUrl)})`,
  );
  assert(
    second.result === undefined || second.result.issueUrl === undefined,
    `row: and neither did the second (${String(second.result?.issueUrl)})`,
  );
  const after = await readdir(dir);
  assert(
    after.includes(name),
    `row: and the corrupt row is left for whoever has to explain the filing (${after.join(", ")})`,
  );
  assert(
    !after.some((n) => n.includes(".claimed.")),
    `row: with no claimed copy of it left behind (${after.filter((n) => n.startsWith(CLAIM_PREFIX)).join(", ")})`,
  );
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
