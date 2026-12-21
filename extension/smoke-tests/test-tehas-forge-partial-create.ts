#!/usr/bin/env bun
/**
 * test-tehas-forge-partial-create.ts — the create half of an issue, when the
 * marks half fails.
 *
 * On the tehas backend `issueCreate` is a compound step: one `blueprint create`
 * then one `ticket mark` per label. A bare mark refusal carries its own retry
 * instruction, which for this compound step points the caller back at
 * `issueCreate` and files a duplicate blueprint — so a failed mark must throw
 * a refusal that names the created number, lists the labels that did not
 * land, and forbids re-creating. The success half pins that each label is
 * marked exactly once. The argv shape of the writes surface is
 * `test-tehas-forge-writes.ts`; the failure mapping itself is
 * `test-tehas-forge-errors.ts`.
 *
 * Run: cd extension && bun run smoke-tests/test-tehas-forge-partial-create.ts
 */
import type { ForgeDetection } from "../src/forge-detect.ts";
import { TehasForgeError } from "../src/forge-mapping-tehas.ts";
import { createTehasForge } from "../src/forge-tehas.ts";
import { ghDetection } from "./forge-fixtures.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";
import { mkTehasExec, tehasFailText, tehasOkText } from "./lib/tehas-fake-forge.ts";

const det: ForgeDetection = { ...ghDetection("acme", "widget"), backend: "tehas" };

const CREATED = {
  number: 99,
  title: "A new issue",
  body: "the body",
  state: "OPEN",
  url: "https://github.com/acme/widget/issues/99",
  author: "dev",
};

/** Stubbed private: the public gate's `gh` lookup is the gh/glab adapter's path, not this backend's. */
const visibility = async () => true;

async function refused(fn: () => Promise<unknown>): Promise<Error> {
  try {
    const value = await fn();
    throw new Error(`expected a refusal, got ${JSON.stringify(value)}`);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("expected a refusal")) throw e;
    if (e instanceof Error) return e;
    throw new Error(`refusal was not an Error: ${String(e)}`);
  }
}

async function main(): Promise<void> {
  console.log("tehas partial create: a failed mark is not a fresh create");

  await check(
    "a failed ticket mark after a created blueprint refuses without inviting a re-create",
    async () => {
      const { fn, calls } = mkTehasExec({
        "blueprint create": { stdout: tehasOkText(CREATED) },
        "ticket mark 99": {
          code: 69,
          stdout: tehasFailText("unavailable", "transient", "the host is temporarily down"),
        },
      });
      const forge = createTehasForge(det, { visibility, execFn: fn });
      const err = await refused(() =>
        forge.issueCreate("A new issue", "the body", { labels: ["enhancement", "bug"] }),
      );
      assert(err instanceof TehasForgeError, `error type: ${err.name}`);
      const refusal = err as TehasForgeError;
      assert(refusal.kind === "unavailable", `kind: ${refusal.kind}`);
      assert(refusal.exitCode === 69, `exitCode: ${String(refusal.exitCode)}`);
      assert(refusal.message.includes("99"), `names the created number: ${refusal.message}`);
      assert(
        refusal.message.includes('"enhancement"') && refusal.message.includes('"bug"'),
        `names the labels that did not land: ${refusal.message}`,
      );
      assert(
        refusal.message.includes("do not create again"),
        `forbids a re-create: ${refusal.message}`,
      );
      assert(
        refusal.message.includes("mark the existing issue"),
        `points at marking, not creating: ${refusal.message}`,
      );
      assert(
        !refusal.message.includes("safe to retry"),
        `the bare retry instruction is overridden: ${refusal.message}`,
      );
      const marks = calls.filter((c) => c.includes("ticket mark"));
      assert(marks.length === 1, `no mark attempted after the failure: ${JSON.stringify(calls)}`);
    },
  );

  await check("the success path marks each requested label exactly once", async () => {
    const { fn, calls } = mkTehasExec({
      "blueprint create": { stdout: tehasOkText(CREATED) },
      "ticket mark 99": { stdout: tehasOkText(null) },
    });
    const forge = createTehasForge(det, { visibility, execFn: fn });
    const issue = await forge.issueCreate("A new issue", "the body", {
      labels: ["bug", "needs-triage"],
    });
    assert(issue.number === 99, `number: ${String(issue.number)}`);
    const marks = calls.filter((c) => c.includes("ticket mark 99"));
    assert(marks.length === 2, `one mark per label: ${JSON.stringify(marks)}`);
    assert(
      marks.filter((c) => c.includes("ticket mark 99 bug")).length === 1 &&
        marks.filter((c) => c.includes("ticket mark 99 needs-triage")).length === 1,
      `each name marked exactly once: ${JSON.stringify(marks)}`,
    );
    assert(
      issue.labels.map((l) => l.name).join(",") === "bug,needs-triage",
      `returned labels: ${JSON.stringify(issue.labels)}`,
    );
  });

  forgeExitCode("tehas partial create: OK");
}

void main();
