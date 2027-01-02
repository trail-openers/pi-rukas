#!/usr/bin/env bun
/** Bounded fan-out, isolated scratch copies, and the whole-cross-check clock. */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { copyScratchCell, crossCheckClock, taskLimiter } from "../src/lean-direct-attempts-cross.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
{
  const limiter = taskLimiter(3);
  let active = 0;
  let widest = 0;
  const values = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      limiter.run(async () => {
        active++;
        widest = Math.max(widest, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active--;
        return i;
      }),
    ),
  );
  assert(
    widest > 1 && widest <= 3 && values.every((v, i) => v === i),
    `the limiter bounds width without losing results (widest ${String(widest)})`,
  );
}

const sandbox = mkdtempSync(path.join(tmpdir(), "lean-attempts-cross-"));
try {
  const template = path.join(sandbox, "template");
  mkdirSync(path.join(template, ".git"), { recursive: true });
  writeFileSync(path.join(template, "source.txt"), "base\n");
  writeFileSync(path.join(template, ".git", "template"), "metadata\n");
  const one = path.join(sandbox, "one");
  const two = path.join(sandbox, "two");
  copyScratchCell(template, one);
  copyScratchCell(template, two);
  writeFileSync(path.join(one, "source.txt"), "one\n");
  writeFileSync(path.join(one, ".git", "cell"), "one\n");
  assert(
    readFileSync(path.join(two, "source.txt"), "utf8") === "base\n" &&
      !existsSync(path.join(two, ".git", "cell")) &&
      !existsSync(path.join(template, ".git", "cell")),
    "copied cells do not see one another's working or git-metadata files",
  );

  const other = path.join(sandbox, "other");
  mkdirSync(other);
  writeFileSync(path.join(other, "source.txt"), "other\n");
  const linkedDestination = path.join(sandbox, "linked-destination");
  symlinkSync(other, linkedDestination, "dir");
  copyScratchCell(template, linkedDestination);
  assert(
    readFileSync(path.join(other, "source.txt"), "utf8") === "other\n" &&
      !lstatSync(linkedDestination).isSymbolicLink(),
    "a stale destination link is replaced instead of overwriting another tree",
  );

  const external = path.join(sandbox, "external.txt");
  writeFileSync(external, "external\n");
  symlinkSync(external, path.join(template, "linked.txt"));
  const linkedOne = path.join(sandbox, "linked-one");
  const linkedTwo = path.join(sandbox, "linked-two");
  copyScratchCell(template, linkedOne);
  copyScratchCell(template, linkedTwo);
  writeFileSync(path.join(linkedOne, "linked.txt"), "one\n");
  assert(
    readFileSync(path.join(linkedTwo, "linked.txt"), "utf8") === "external\n" &&
      readFileSync(external, "utf8") === "external\n",
    "provisioned symlinks are copied as independent files, not shared with another cell",
  );
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

{
  let expired = 0;
  let now = 1_000;
  const clock = crossCheckClock(
    { run: { deadlineMs: undefined }, now: () => now },
    25,
    () => expired++,
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  now += 25;
  assert(
    clock.expired() && clock.signal.aborted && expired === 1 && clock.remainingMs() <= 0,
    "a run without a deadline still gets a whole-cross-check bound",
  );
  clock.dispose();
}

{
  let now = 1_000;
  const clock = crossCheckClock({ run: { deadlineMs: undefined }, now: () => now }, 1_000);
  now += 1_001;
  assert(clock.expired(), "the run clock also expires a cross-check without a host deadline");
  clock.dispose();
}

if (failures() !== 0) process.exit(1);
console.log("\nAll lean-direct-attempts cross checks passed.");
