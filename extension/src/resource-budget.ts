/**
 * resource-budget — the host budget and the limits a cycle runs with, as data
 * (#1325). Reported in the headless `--json` result and `--capabilities`, and
 * traced at cycle start, so a host can see what the cycle chose and why.
 *
 * Each limit carries its `source`: `env` when an explicit setting decided it,
 * `budget` when the host budget lowered the default, `default` otherwise.
 * Every limit is per process except `hostSpawnCap`, which bounds the children
 * of every process sharing its slot directory (#1528); the two spawn caps say
 * which they are in `scope`.
 */

import {
  type HostBudget,
  envCount,
  hostBudget,
  lensConcurrency,
  verifyConcurrency,
} from "./host-resources.ts";
import { hostSpawnCap, hostSpawnDegraded } from "./host-spawn-slots.ts";
import { spawnCap } from "./spawn-semaphore.ts";
import { trace } from "./trace.ts";
import { effectiveMaxWorkstreams, maxWorkstreams } from "./work-driver-plan-workstreams.ts";

type Source = "env" | "budget" | "default";

export interface Limit {
  value: number;
  source: Source;
}

export interface ResourceReport {
  host: Omit<HostBudget, "workstreamSlots" | "verifyConcurrency" | "lensSlots">;
  budget: { workstreamSlots: number; verifyConcurrency: number; lensSlots: number };
  limits: {
    parallelGroups: Limit;
    maxWorkstreams: Limit;
    /** `0` = unbounded (explicit `PI_ENSEMBLE_VERIFY_CONCURRENCY=0`). */
    verifyConcurrency: Limit;
    /** Concurrent lens children (#1591). `0` = unbounded (explicit `PI_ENSEMBLE_LENS_CONCURRENCY=0`). */
    lensConcurrency: Limit;
    /** Concurrent children of this process. `0` = unbounded (the semaphore is off). */
    spawnCap: Limit & { scope: "process" };
    /** Concurrent children host-wide (#1528). `0` = unbounded (the host bound is off). */
    hostSpawnCap: Limit & {
      scope: "host";
      /**
       * #1871 — present when the host-wide bound is NOT in force (a slot
       * directory that exists but this process cannot write). The spawn still
       * runs and the per-process cap still applies, but a host reading
       * `value` alone would believe a cap that is not being enforced.
       * Additive to the published capabilities document: no
       * `CAPABILITIES_VERSION` bump.
       */
      degraded?: { reason: string };
    };
  };
}

function limit(value: number, explicit: boolean, staticDefault: number): Limit {
  return { value, source: explicit ? "env" : value < staticDefault ? "budget" : "default" };
}

/** Three concurrent cycles by default; `PI_ENSEMBLE_PARALLEL_GROUPS` overrides either way. */
const PARALLEL_GROUPS_DEFAULT = 3;

/**
 * The concurrency the `--capabilities` budget reports: the env setting or the
 * default, lowered so cycles × the workstream ceiling fits the host's
 * workstream slots. An explicit `PI_ENSEMBLE_PARALLEL_GROUPS` wins; `0` in
 * `PI_ENSEMBLE_PARALLEL_WORK` serialises to a single group; the budget never
 * raises the default.
 */
function effectiveParallelGroupsFor(): { value: number; resolved: number } {
  const env = Number(process.env.PI_ENSEMBLE_PARALLEL_GROUPS);
  const resolved = Number.isFinite(env) && env > 0 ? env : PARALLEL_GROUPS_DEFAULT;
  if (process.env.PI_ENSEMBLE_PARALLEL_WORK === "0") return { value: 1, resolved };
  if (Number(process.env.PI_ENSEMBLE_PARALLEL_GROUPS) > 0) return { value: resolved, resolved };
  const perGroup = effectiveMaxWorkstreams();
  return {
    value: Math.min(resolved, Math.max(1, Math.floor(hostBudget().workstreamSlots / perGroup))),
    resolved,
  };
}

/**
 * The concurrency in force: the env setting or the default, lowered so cycles
 * × the workstream ceiling fits the host's workstream slots. The single
 * reader of that figure — the capabilities report and the headless input
 * inventory's `PI_ENSEMBLE_PARALLEL_GROUPS` row.
 */
export function effectiveParallelGroups(): number {
  return effectiveParallelGroupsFor().value;
}

/**
 * The setting as configured — the declared default or an explicit env value,
 * before the host budget lowers it. The headless input inventory lists a
 * setting's DEFAULT, which is the configured value; the budget-lowered figure
 * is `effectiveParallelGroups()`.
 */
export function resolvedParallelGroups(): number {
  return effectiveParallelGroupsFor().resolved;
}

function fromEnv(key: string, value: number): Source {
  return process.env[key] !== undefined && Number(process.env[key]) === value ? "env" : "default";
}

/** The host budget and the effective limits, read from the live resolvers. */
export function resourceReport(): ResourceReport {
  const { workstreamSlots, verifyConcurrency: verifyDefault, lensSlots, ...host } = hostBudget();
  const groupsExplicit =
    process.env.PI_ENSEMBLE_PARALLEL_WORK === "0" ||
    Number(process.env.PI_ENSEMBLE_PARALLEL_GROUPS) > 0;
  const groups = effectiveParallelGroupsFor();
  return {
    host,
    budget: { workstreamSlots, verifyConcurrency: verifyDefault, lensSlots },
    limits: {
      parallelGroups: limit(groups.value, groupsExplicit, groups.resolved),
      maxWorkstreams: limit(
        effectiveMaxWorkstreams(),
        Number(process.env.PI_ENSEMBLE_MAX_WORKSTREAMS) >= 1,
        maxWorkstreams(),
      ),
      verifyConcurrency: {
        value: verifyConcurrency(),
        source: envCount("PI_ENSEMBLE_VERIFY_CONCURRENCY", 0) !== undefined ? "env" : "budget",
      },
      lensConcurrency: {
        value: lensConcurrency(),
        source: envCount("PI_ENSEMBLE_LENS_CONCURRENCY", 0) !== undefined ? "env" : "budget",
      },
      spawnCap: {
        value: spawnCap(),
        source: fromEnv("PI_ENSEMBLE_SPAWN_CAP", spawnCap()),
        scope: "process",
      },
      hostSpawnCap: {
        value: hostSpawnCap(),
        source: fromEnv("PI_ENSEMBLE_HOST_SPAWN_CAP", hostSpawnCap()),
        scope: "host",
        // Read at report time: the reason is whatever the last acquisition
        // attempt found, so a directory that became unusable shows up in the
        // next budget the cycle prints.
        ...(hostSpawnDegraded() ? { degraded: hostSpawnDegraded() } : {}),
      },
    },
  };
}

/** One trace line naming the budget and the limits it produced. */
export function traceResourceBudget(issue: number): void {
  const r = resourceReport();
  const gib = (r.host.memoryBytes / 1024 ** 3).toFixed(1);
  const l = r.limits;
  const pids = r.host.pidsMax ?? "unlimited";
  const degraded = l.hostSpawnCap.degraded ? ` [DEGRADED: ${l.hostSpawnCap.degraded.reason}]` : "";
  trace(
    `work-driver: #${issue} resource budget — ${r.host.cpus} cpu (${r.host.cpuSource}), ${gib} GiB (${r.host.memorySource}), pids ${pids}, cgroup ${r.host.cgroup}; groups ${l.parallelGroups.value} (${l.parallelGroups.source}), workstreams ${l.maxWorkstreams.value} (${l.maxWorkstreams.source}), verify ${l.verifyConcurrency.value || "unbounded"} (${l.verifyConcurrency.source}), lenses ${l.lensConcurrency.value || "unbounded"} (${l.lensConcurrency.source}), children ${l.spawnCap.value || "unbounded"} per process / ${l.hostSpawnCap.value || "unbounded"} host-wide${degraded}`,
  );
}
