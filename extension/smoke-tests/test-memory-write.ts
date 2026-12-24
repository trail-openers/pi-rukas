#!/usr/bin/env bun
/**
 * The value instrument: `memory-stats` must be able to answer whether memory
 * provides value, from data the vipune CLI does not surface.
 *
 * Nothing recorded whether a memory was ever read, so the stats read the store
 * directly for retrieval telemetry and for each row's status and type.
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";
import { readMemoryStats, renderMemoryStats } from "../src/memory-stats.ts";

const execp = promisify(exec);

/** The owner/repo slug the current git remote reduces to, or nothing. */
async function expectedSlugFromRemote(): Promise<string | undefined> {
  try {
    const { stdout } = await execp("git config --get remote.origin.url", { cwd: process.cwd() });
    const url = stdout.trim();
    if (!url) return undefined;
    const match = url.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/);
    return match?.[1];
  } catch {
    return undefined;
  }
}


let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ------------------------------------- the value instrument, on the live store

{
  // The slug is derived from the ACTUAL git remote rather than hardcoded, so
  // the test passes whether the remote is still `randomm/pi-ensemble` (the
  // GitHub transfer has not happened yet) or has become `trail-openers/pi-rukas`.
  const slug = await expectedSlugFromRemote();
  const s = await readMemoryStats(slug ?? "no-such-project-xyz");
  if (!s) {
    console.log("… no live vipune store — skipping the value-instrument check");
  } else {
    assert(s.rows > 0, `reads the live store: ${s.rows} rows`);
    assert(
      s.totalRetrievals > 0,
      `retrieval telemetry IS readable despite vipune#179: ${s.totalRetrievals} retrievals`,
    );
    assert(
      typeof s.neverRetrieved === "number" && s.neverRetrieved <= s.rows,
      `never-retrieved is computable: ${s.neverRetrieved}/${s.rows}`,
    );
    assert(
      Object.keys(s.byStatus).length > 0 && Object.keys(s.byType).length > 0,
      "status and type are recovered — neither is returned by any vipune command",
    );
    const r = renderMemoryStats(s);
    assert(/never retrieved/.test(r) && /retrievals/.test(r), "the summary names both signals");
  }

  const absent = await readMemoryStats("no-such-project-xyz");
  assert(absent === undefined, "an unknown project yields undefined, not a throw");
  const noDb = await readMemoryStats("x", "/nonexistent/path/to.db");
  assert(noDb === undefined, "a missing database yields undefined — never a failed command");
}

console.log(`\nexit ${exit}`);
process.exit(exit);
