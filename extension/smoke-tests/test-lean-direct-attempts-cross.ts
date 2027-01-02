#!/usr/bin/env bun
/** Bounded fan-out, isolated scratch copies, and the whole-cross-check clock. */
import {
  chmodSync,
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
import { execp } from "../src/exec.ts";
import { execWithSignal } from "../src/exec-cancel.ts";
import {
  copyScratchCell,
  crossCheckClock,
  mapBounded,
  taskLimiter,
} from "../src/lean-direct-attempts-cross.ts";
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
  const one = path.join(sandbox, "one-parent", "cell");
  const two = path.join(sandbox, "two-parent", "cell");
  await copyScratchCell(template, one);
  await copyScratchCell(template, two);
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
  await copyScratchCell(template, linkedDestination);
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
  await copyScratchCell(template, linkedOne);
  await copyScratchCell(template, linkedTwo);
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

{
  const sandbox = mkdtempSync(path.join(tmpdir(), "lean-attempts-readonly-"));
  const template = path.join(sandbox, "template");
  const readonly = path.join(template, "readonly");
  const destination = path.join(sandbox, "cell");
  mkdirSync(readonly, { recursive: true });
  writeFileSync(path.join(readonly, "file.txt"), "read only\n", { mode: 0o444 });
  chmodSync(readonly, 0o555);
  try {
    await copyScratchCell(template, destination);
    assert(
      readFileSync(path.join(destination, "readonly", "file.txt"), "utf8") === "read only\n",
      "read-only source directories can be copied and cleaned up",
    );
  } finally {
    for (const dir of [readonly, path.join(destination, "readonly")]) {
      try {
        chmodSync(dir, 0o755);
      } catch {
        // The destination may not have been created after a copy refusal.
      }
    }
    rmSync(sandbox, { recursive: true, force: true });
  }
}

{
  // Nested wrappers must pass BOTH signals to the executor, not replace the wall with the run signal.
  const wall = new AbortController();
  const run = new AbortController();
  let underlyingSignal: AbortSignal | undefined;
  let killed = false;
  const underlying = ((_cmd: string, opts?: { signal?: AbortSignal }) => {
    underlyingSignal = opts?.signal;
    return new Promise<{ stdout: string }>((_resolve, reject) => {
      opts?.signal?.addEventListener(
        "abort",
        () => {
          killed = true;
          reject(new Error("killed"));
        },
        { once: true },
      );
    });
  }) as never;
  const wrapped = execWithSignal(execWithSignal(underlying, run.signal), wall.signal);
  const rejected = wrapped("runner").then(
    () => false,
    () => true,
  );
  wall.abort();
  assert(
    (await rejected) && killed && underlyingSignal?.aborted === true,
    "the wall signal reaches the underlying executor and terminates its command",
  );
}

{
  // Exercise the same nested wrappers with a real process, not only a fake executor.
  const wall = new AbortController();
  const run = new AbortController();
  let underlyingSignal: AbortSignal | undefined;
  const observingExec = ((cmd: string, opts?: Parameters<typeof execp>[1]) => {
    underlyingSignal = opts?.signal;
    return execp(cmd, opts);
  }) as never;
  const wrapped = execWithSignal(execWithSignal(observingExec, run.signal), wall.signal);
  const wallTimer = setTimeout(() => wall.abort(), 25);
  const watchdog = setTimeout(() => {
    run.abort();
    wall.abort();
  }, 5_000);
  const started = Date.now();
  let rejected = false;
  try {
    rejected = await wrapped("sh", { argv: ["-c", "sleep 30"] }).then(
      () => false,
      () => true,
    );
  } finally {
    clearTimeout(wallTimer);
    clearTimeout(watchdog);
    run.abort();
    wall.abort();
  }
  assert(
    rejected && underlyingSignal?.aborted === true && Date.now() - started < 5_000,
    "the cross-check wall kills a real nested-wrapper process",
  );
}

{
  // A large first caller cannot enqueue the whole set ahead of a second caller.
  const limiter = taskLimiter(4);
  let active = 0;
  let widest = 0;
  let firstFinished = false;
  const runSet = (prefix: string, count: number) =>
    mapBounded(
      Array.from({ length: count }, (_, i) => `${prefix}-${String(i)}`),
      async () => {
        active++;
        widest = Math.max(widest, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active--;
        return prefix;
      },
      limiter,
    );
  const first = runSet("first", 12).then(() => {
    firstFinished = true;
  });
  const second = runSet("second", 2);
  await second;
  assert(
    !firstFinished && widest <= 4,
    `a large cell cannot starve another cell's files (first finished ${String(firstFinished)}, widest ${String(widest)})`,
  );
  await first;
}

{
  const sandbox = mkdtempSync(path.join(tmpdir(), "lean-attempts-copy-wall-"));
  try {
    const template = path.join(sandbox, "template");
    mkdirSync(template);
    writeFileSync(path.join(template, "large.bin"), Buffer.alloc(8 * 1024 * 1024));
    const controller = new AbortController();
    const copying = copyScratchCell(template, path.join(sandbox, "cell"), controller.signal);
    const timer = setTimeout(() => controller.abort(), 0);
    let rejected = false;
    try {
      await copying;
    } catch {
      rejected = true;
    } finally {
      clearTimeout(timer);
    }
    assert(rejected && controller.signal.aborted, "an asynchronous copy observes the cross-check wall");
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

if (failures() !== 0) process.exit(1);
console.log("\nAll lean-direct-attempts cross checks passed.");
