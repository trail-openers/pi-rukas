/**
 * host-resources — what this host can run at once (#1325).
 *
 * Parallelism used to be sized from constants alone: 3 parallel groups × up
 * to 6 workstreams, each running a full verify suite, whatever the machine.
 * In a CPU-limited container that became verify timeouts and fork
 * exhaustion. This module reads static machine limits once, samples temp
 * capacity for each budget, and derives the limits:
 *
 *   - CPUs: `os.availableParallelism()`, lowered by a cgroup CPU quota
 *     (v2 `cpu.max`, v1 `cpu.cfs_quota_us` / `cpu.cfs_period_us`).
 *   - Memory: `os.totalmem()`, lowered by a cgroup memory limit
 *     (v2 `memory.max`, v1 `memory.limit_in_bytes`).
 *   - Processes: the cgroup pid limit (v2 / v1 `pids.max`, docker
 *     `--pids-limit`), which counts threads too. Unset when unlimited (#1591).
 *   - Temp: the free room of the reviewer-tree directory. A tmpfs there is
 *     charged against memory rather than treated as additional capacity.
 *
 * The cgroup v2 limits are read along the process's own cgroup path up to the
 * root, so a limit set on a parent slice counts. No cgroup files (macOS, an
 * unlimited host) leaves the os values.
 *
 * The budget only LOWERS the static defaults; it never raises them. The group
 * and workstream defaults (3 × 6) survive only from about 9 CPUs and 18 GiB
 * up (16 / 32 GiB comfortably): an 8-CPU / 16 GiB host runs 2 groups and 4
 * concurrent verifies, and a 2-3 CPU host serialises verify. Verify runs had
 * no bound before, so any host can now queue them. An explicit env setting
 * always wins over the budget (the callers check the env first):
 * `PI_ENSEMBLE_VERIFY_CONCURRENCY=0`, `PI_ENSEMBLE_PARALLEL_GROUPS`,
 * `PI_ENSEMBLE_MAX_WORKSTREAMS` restore the old behaviour.
 *
 * Also owns the verify semaphore: a FIFO ceiling on concurrent driver-run
 * verify commands (`PI_ENSEMBLE_VERIFY_CONCURRENCY`), which are the
 * CPU-heavy part of a cycle and were bounded by nothing.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TempResources, readTempResources } from "./temp-resources.ts";

const GIB = 1024 ** 3;

/** A fresh checkout plus a from-scratch build is larger than one GiB. */
export const REVIEWER_BUILD_BYTES = 2 * GIB;

export interface HostResources {
  cpus: number;
  cpuSource: "os" | "cgroup-v2" | "cgroup-v1";
  memoryBytes: number;
  memorySource: "os" | "cgroup-v2" | "cgroup-v1";
  cgroup: "v2" | "v1" | "none";
  /** The cgroup's `pids.max` (processes AND threads); absent when unlimited or unreadable. */
  pidsMax?: number;
  /** Capacity of the directory used for reviewer trees, when it could be measured. */
  temp?: TempResources;
  /** Temp measurements in the host resource record. */
  tempFreeBytes?: number;
  tempTotalBytes?: number;
  tempFs?: TempResources["filesystem"];
  tempIsTmpfs?: boolean;
}

export interface HostBudget extends HostResources {
  /**
   * Concurrent workstreams (developer children, each running its own tests)
   * the host carries: two per CPU (a developer spends most of its time waiting
   * on the model) and one per GiB of memory, whichever is lower.
   */
  workstreamSlots: number;
  /** Default verify concurrency: one run per 2 CPUs and per 2 GiB, at least 1. */
  verifyConcurrency: number;
  /**
   * Concurrent reviewer children (lens and adversarial; #1591). A reviewer can
   * run the product's gate, so the budget is lowered by the pid limit at
   * PIDS_PER_LENS each and by the temp space a from-scratch build needs. On
   * tmpfs the space already in use is charged against memory, not added beside it.
   */
  lensSlots: number;
}

/**
 * Pids one lens child may use at its peak. #1591: six lenses running a
 * product's parallel shell gate side by side exhausted a 3072 `pids.max`
 * (about 512 each, where a whole cycle otherwise peaks near 71). Twice that
 * observed peak leaves headroom for the driver and a burst: 3072 runs 3.
 */
export const PIDS_PER_LENS = 1024;

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return undefined;
  }
}

/** A positive number from a cgroup file, or undefined for `max`, -1, absent or garbage. */
function readLimit(file: string): number | undefined {
  const n = Number(readText(file));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** CPUs a quota allows: `quota / period`, floored, at least 1. */
const quotaCpus = (quota: number | undefined, period: number | undefined) =>
  quota !== undefined && period !== undefined ? Math.max(1, Math.floor(quota / period)) : undefined;

/**
 * Read the host's CPU and memory limits. `root` is the filesystem root the
 * `/proc` and `/sys` paths resolve under — a test points it at a fixture tree.
 */
export function readHostResources(
  root = "/",
  osCpus: number = os.availableParallelism(),
  osMemory: number = os.totalmem(),
  tempDir: string = os.tmpdir(),
): HostResources {
  const temp = readTempResources(tempDir, path.join(root, "proc", "self", "mounts"));
  const out: HostResources = {
    cpus: osCpus,
    cpuSource: "os",
    memoryBytes: osMemory,
    memorySource: "os",
    cgroup: "none",
    ...(temp === undefined
      ? {}
      : {
          tempFreeBytes: temp.freeBytes,
          tempTotalBytes: temp.totalBytes,
          tempFs: temp.filesystem,
          tempIsTmpfs: temp.filesystem === "tmpfs",
        }),
  };
  const cgRoot = path.join(root, "sys", "fs", "cgroup");
  const lower = (
    cpus: number | undefined,
    mem: number | undefined,
    src: "cgroup-v2" | "cgroup-v1",
  ) => {
    if (cpus !== undefined && cpus < out.cpus) Object.assign(out, { cpus, cpuSource: src });
    if (mem !== undefined && mem < out.memoryBytes)
      Object.assign(out, { memoryBytes: mem, memorySource: src });
  };
  const lowerPids = (pids: number | undefined) => {
    if (pids !== undefined && (out.pidsMax === undefined || pids < out.pidsMax)) out.pidsMax = pids;
  };
  const own = (readText(path.join(root, "proc", "self", "cgroup")) ?? "")
    .split("\n")
    .find((l) => l.startsWith("0::"));
  if (own !== undefined && readText(path.join(cgRoot, "cgroup.controllers")) !== undefined) {
    out.cgroup = "v2";
    // Walk from the process's own cgroup up to the root: the tightest limit wins.
    let dir = path.join(cgRoot, own.slice(3));
    for (;;) {
      const [quota, period] = (readText(path.join(dir, "cpu.max")) ?? "").split(/\s+/);
      lower(
        quotaCpus(Number(quota) || undefined, Number(period) || undefined),
        readLimit(path.join(dir, "memory.max")),
        "cgroup-v2",
      );
      lowerPids(readLimit(path.join(dir, "pids.max")));
      if (path.relative(cgRoot, dir) === "" || !dir.startsWith(cgRoot)) break;
      dir = path.dirname(dir);
    }
    return out;
  }
  const v1Cpu = ["cpu", "cpu,cpuacct"]
    .map((d) => path.join(cgRoot, d))
    .find((d) => readText(path.join(d, "cpu.cfs_period_us")) !== undefined);
  const v1Mem = readLimit(path.join(cgRoot, "memory", "memory.limit_in_bytes"));
  const v1Pids = readLimit(path.join(cgRoot, "pids", "pids.max"));
  if (v1Cpu !== undefined || v1Mem !== undefined || v1Pids !== undefined) {
    out.cgroup = "v1";
    lowerPids(v1Pids);
    const cpus = v1Cpu
      ? quotaCpus(
          readLimit(path.join(v1Cpu, "cpu.cfs_quota_us")),
          readLimit(path.join(v1Cpu, "cpu.cfs_period_us")),
        )
      : undefined;
    lower(cpus, v1Mem, "cgroup-v1");
  }
  return out;
}

/** Derive the budget from the host's resources. Pure. */
export function budgetFor(r: HostResources, tempOverride?: TempResources): HostBudget {
  const memGib = r.memoryBytes / GIB;
  const workstreamSlots = Math.max(1, Math.min(r.cpus * 2, Math.floor(memGib)));
  const temp =
    tempOverride ??
    r.temp ??
    (r.tempFreeBytes === undefined
      ? undefined
      : {
          freeBytes: r.tempFreeBytes,
          totalBytes: r.tempTotalBytes ?? r.tempFreeBytes,
          filesystem: r.tempFs ?? (r.tempIsTmpfs === true ? "tmpfs" : "unknown"),
        });
  // A tmpfs is backed by RAM. Only the space already in use reduces the RAM
  // left for reviewers; its total capacity may legitimately exceed RAM.
  const tmpfsUsedBytes =
    temp?.filesystem === "tmpfs" &&
    Number.isFinite(temp.totalBytes) &&
    Number.isFinite(temp.freeBytes)
      ? Math.max(0, temp.totalBytes - temp.freeBytes)
      : 0;
  const reviewerMemoryBytes = Math.max(0, r.memoryBytes - tmpfsUsedBytes);
  // On a tmpfs the build's pages and the compiler share RAM. Charge that
  // shared pool at the build size instead of giving it a separate one-GiB
  // memory allowance beside the temp-space allowance.
  const reviewerMemoryShare = temp?.filesystem === "tmpfs" ? REVIEWER_BUILD_BYTES : GIB;
  const reviewerMemorySlots = Math.max(0, Math.floor(reviewerMemoryBytes / reviewerMemoryShare));
  const tempSlots =
    temp === undefined
      ? Number.POSITIVE_INFINITY
      : Math.max(
          0,
          Math.floor((Number.isFinite(temp.freeBytes) ? temp.freeBytes : 0) / REVIEWER_BUILD_BYTES),
        );
  const pidSlots =
    r.pidsMax === undefined ? workstreamSlots : Math.floor(r.pidsMax / PIDS_PER_LENS);
  return {
    ...r,
    workstreamSlots,
    verifyConcurrency: Math.max(1, Math.min(Math.floor(r.cpus / 2), Math.floor(memGib / 2))),
    lensSlots: Math.max(0, Math.min(workstreamSlots, reviewerMemorySlots, pidSlots, tempSlots)),
  };
}

let cachedResources: HostResources | undefined;
let injectedBudget: HostBudget | undefined;

/**
 * The static host limits are read once; temp capacity is sampled on every
 * budget read because reviewer trees consume it while earlier reviews run.
 */
export function hostBudget(): HostBudget {
  if (injectedBudget !== undefined) return injectedBudget;
  if (cachedResources === undefined) cachedResources = readHostResources();
  const resources = cachedResources;
  const temp = readTempResources();
  return budgetFor(
    {
      ...resources,
      temp,
      tempFreeBytes: temp?.freeBytes,
      tempTotalBytes: temp?.totalBytes,
      tempFs: temp?.filesystem,
      tempIsTmpfs: temp?.filesystem === "tmpfs",
    },
    temp,
  );
}

/** Test seam: replace (or with no argument, re-read) the host budget. */
export function __setHostBudget(b?: HostBudget): void {
  injectedBudget = b;
  if (b === undefined) cachedResources = undefined;
}

/** A positive integer env value, or undefined when unset / garbage. */
export function envCount(name: string, min = 1): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min ? n : undefined;
}

/**
 * Concurrent driver-run verify commands allowed. `PI_ENSEMBLE_VERIFY_CONCURRENCY`
 * wins (`0` = unbounded, the pre-#1325 behaviour); otherwise the budget's.
 */
export function verifyConcurrency(): number {
  return envCount("PI_ENSEMBLE_VERIFY_CONCURRENCY", 0) ?? hostBudget().verifyConcurrency;
}

/**
 * Concurrent reviewer children allowed across the process (lens and
 * adversarial; #1591). `PI_ENSEMBLE_LENS_CONCURRENCY` wins (`0` = unbounded,
 * the pre-#1591 fan-out); otherwise the budget's.
 */
export function lensConcurrency(): number {
  return envCount("PI_ENSEMBLE_LENS_CONCURRENCY", 0) ?? hostBudget().lensSlots;
}

/**
 * Admission capacity for the reviewer pool. Unlike the reported lens
 * concurrency, an explicit zero here means unbounded; a computed zero means
 * that no reviewer build fits and must not be mistaken for that opt-out.
 */
export function reviewerConcurrency(): number {
  const explicit = envCount("PI_ENSEMBLE_LENS_CONCURRENCY", 0);
  if (explicit !== undefined) return explicit === 0 ? Number.POSITIVE_INFINITY : explicit;
  return hostBudget().lensSlots;
}

let active = 0;
const waiting: Array<() => void> = [];
// Marks the async context of a run that holds a slot.
const holding = new AsyncLocalStorage<true>();

/**
 * Run one verify command holding a slot, queueing FIFO at the ceiling. Wrap
 * only the leaf exec of the command — a slot holder must never wait on
 * anything else (a lock), or a full pool could deadlock. A call made inside a
 * run that already holds a slot runs in that slot: an exec wrapped by verify
 * attribution probes the base from inside the outer run's slot, and queueing
 * there at a ceiling of 1 waits on itself forever.
 */
export async function withVerifySlot<T>(fn: () => Promise<T>): Promise<T> {
  const cap = verifyConcurrency();
  if (cap === 0 || holding.getStore()) return fn();
  if (active >= cap) await new Promise<void>((resolve) => waiting.push(resolve));
  else active += 1;
  try {
    return await holding.run(true, fn);
  } finally {
    // Hand the slot straight to the next waiter (active stays the same), so a
    // late arrival cannot overtake the queue between release and wake-up.
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  }
}
