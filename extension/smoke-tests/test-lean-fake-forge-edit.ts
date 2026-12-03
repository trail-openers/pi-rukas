#!/usr/bin/env bun
/**
 * The fake forge keeps an edit a case makes while one of its clients sits between reading the state and
 * writing it back. A lean run leaves a forge read running past its own end (the merge subject is primed
 * without being awaited), and on a slow machine that client wrote the ticket it had read over the next
 * case's edit of it: `test-lean-bad-ticket-rerun.ts` then saw a refusal replayed on a fixed ticket.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakeForge } from "./lib/lean-fake-forge.ts";

const { assert, failures } = makeAssert();
const forge = fakeForge("github", "before");
const scratch = mkdtempSync(path.join(tmpdir(), "fake-forge-edit-"));
const marker = path.join(scratch, "read");
forge.set({ hold: { ms: 1000, marker } });
const client = spawn("gh", ["issue", "view", "7", "--json", "body"], {
  env: { ...process.env, PATH: forge.env.PATH },
  stdio: "ignore",
});
const exited = new Promise<number | null>((resolve) => client.on("exit", resolve));
for (const end = Date.now() + 30_000; !existsSync(marker) && Date.now() < end; )
  await new Promise((resolve) => setTimeout(resolve, 10));
forge.set({ body: "after", hold: undefined });
const code = await exited;
assert(
  existsSync(marker) && code === 0 && forge.read().body === "after",
  `an edit made while a client holds what it read is kept (${forge.read().body}, exit ${code})`,
);
rmSync(scratch, { recursive: true, force: true });
forge.cleanup();
process.exit(failures());
