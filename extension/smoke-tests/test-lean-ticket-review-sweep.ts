#!/usr/bin/env bun
/** The ticket review's scratch trees of a killed run are removed by the next review of the same issue. */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sweepScratch } from "../src/lean-direct-proof-review-tree.ts";
import type { ReviewDeps } from "../src/lean/review-args.ts";
import { worktreePath } from "../src/worktree.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = mkdtempSync(path.join(tmpdir(), "ticket-sweep-"));
const deps = { exec: async () => ({ stdout: "", stderr: "" }) } as unknown as ReviewDeps;
const at = (name: string): string => worktreePath(root, name);
const old = ["lean-7-ticket-adversarial-100-1", "lean-7-ticket-lens-100-2"];
const kept = ["lean-7-ticket-lens-900-1", "lean-70-ticket-lens-100-1", "lean-7"];
for (const name of [...old, ...kept])
  for (const dir of [at(name), `${at(name)}.main`]) mkdirSync(dir, { recursive: true });

await sweepScratch(deps, root, 7, 500);
for (const name of old)
  assert(!existsSync(at(name)) && !existsSync(`${at(name)}.main`), `${name} and its clone are gone`);
for (const name of kept) assert(existsSync(at(name)), `${name} stays`);

rmSync(root, { recursive: true, force: true });
process.exit(failures() === 0 ? 0 : 1);
