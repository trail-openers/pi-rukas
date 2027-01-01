#!/usr/bin/env bun
/**
 * test-tehas-forge-argv.ts — the tehas backend over a REAL spawn: the argv
 * the adapter builds is the argv the CLI receives, token for token.
 *
 * The PATH tier is what proves the transport contract the backend rests on:
 * `tehas-forge` is resolved off PATH by `execp`'s argv form (execFile, never
 * a shell), so the shim records the separate words the CLI got — a title
 * with spaces or metacharacters arrives as ONE token, `--json --forge 1` is
 * pinned on every call, and a call no row answers exits 9 and surfaces as an
 * unread refusal, never as an empty value. The mapping tier
 * (`test-tehas-forge-mapping.ts` and siblings) drives the same adapter over
 * an in-process fake; here `execFn` is left at production's `execp` so a
 * fake executor can never hide an argv-dropping regression. `visibility` is
 * stubbed so the public-hygiene gate never dials a real `gh` (the offline
 * loop records — and reds — any real forge CLI call). A row that names an
 * exit code and a stderr line but no envelope proves the shim replays its
 * row exits through the real rejection route — classification from the code
 * alone (signed-out on exit 4) is then a transport fact, not a fake courtesy.
 *
 * Run: cd extension && bun run smoke-tests/test-tehas-forge-argv.ts
 */
import { FORGE_LIST_LIMIT } from "../src/forge-commands.ts";
import type { ForgeDetection } from "../src/forge-detect.ts";
import { createTehasForge } from "../src/forge-tehas.ts";
import { createForge } from "../src/forge.ts";
import { ghDetection } from "./forge-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, check, forgeExitCode } from "./lib/forge-harness.ts";
import { mkTehasFake, tehasFailText, tehasOkText } from "./lib/tehas-fake-forge.ts";

const det: ForgeDetection = { ...ghDetection("acme", "widget"), backend: "tehas" };
const OID = "c".repeat(40);

/** The public-gate resolver stub: private, so the offline run never dials `gh`. */
const visibility = async () => true;

const BLUEPRINT = {
  number: 42,
  title: "A blueprint",
  body: "the issue body",
  state: "OPEN",
  url: "https://github.com/acme/widget/issues/42",
  author: "dev",
};

async function main(): Promise<void> {
  console.log("tehas argv fidelity: real spawn through execp's argv form");

  await check("createForge's tehas pick runs tehas-forge with separate argv tokens", async () => {
    const fake = mkTehasFake([
      { key: "blueprint view 42", stdout: tehasOkText(BLUEPRINT) },
      { key: "ticket view 42", stdout: tehasOkText({ marks: [{ name: "bug" }] }) },
    ]);
    try {
      await withEnv(fake.env, async () => {
        const forge = createForge(det, { visibility });
        const issue = await forge.issueView(42);
        assert(
          issue.number === 42 && issue.body === "the issue body",
          `view: ${JSON.stringify(issue)}`,
        );
        assert(issue.labels[0]?.name === "bug", `ticket half: ${JSON.stringify(issue.labels)}`);
        const calls = fake.calls();
        assert(calls.length === 2, `two calls: ${JSON.stringify(calls.map((c) => c.argv))}`);
        assert(
          JSON.stringify(calls[0]?.argv) ===
            JSON.stringify(["blueprint", "view", "42", "--json", "--forge", "1"]),
          `tokens, never a shell-joined string: ${JSON.stringify(calls[0]?.argv)}`,
        );
        assert(
          calls[1]?.argv[0] === "ticket" && calls[1]?.argv[1] === "view",
          `ticket argv: ${JSON.stringify(calls[1]?.argv)}`,
        );
      });
    } finally {
      fake.cleanup();
    }
  });

  await check(
    "a title with spaces and metacharacters arrives as ONE argv token; the body file carries the bytes",
    async () => {
      const title = "fix it; rm -rf / --please";
      const body = "the body\nsecond line";
      const fake = mkTehasFake([
        { key: "blueprint create", stdout: tehasOkText({ ...BLUEPRINT, number: 99, title }) },
        { key: "ticket mark 99", stdout: tehasOkText(null) },
      ]);
      try {
        await withEnv(fake.env, async () => {
          const forge = createTehasForge(det, { visibility });
          const issue = await forge.issueCreate(title, body);
          assert(issue.number === 99, `number: ${String(issue.number)}`);
          const created = fake.calls()[0];
          const argv = created?.argv ?? [];
          assert(argv.includes("--title"), `--title: ${JSON.stringify(argv)}`);
          assert(
            argv[argv.indexOf("--title") + 1] === title,
            `metacharacters survive as one word: ${JSON.stringify(argv[argv.indexOf("--title") + 1])}`,
          );
          assert(
            created?.bodyFile === body,
            `body file carried the bytes: ${JSON.stringify(created?.bodyFile)}`,
          );
        });
      } finally {
        fake.cleanup();
      }
    },
  );

  await check("issue close posts its optional comment and closes the ticket", async () => {
    const fake = mkTehasFake([
      { key: "blueprint comment 42", stdout: tehasOkText({ url: "https://example.invalid/comment" }) },
      { key: "ticket close 42", stdout: tehasOkText(null) },
    ]);
    try {
      await withEnv(fake.env, async () => {
        const forge = createTehasForge(det, { visibility });
        await forge.issueClose(42, "Closed by lean");
        const calls = fake.calls();
        assert(
          calls.length === 2 &&
            calls[0]?.argv[0] === "blueprint" &&
            calls[0]?.argv[1] === "comment" &&
            calls[1]?.argv[0] === "ticket" &&
            calls[1]?.argv[1] === "close" &&
            calls[1]?.argv[2] === "42",
          `comment then ticket close: ${JSON.stringify(calls.map((c) => c.argv))}`,
        );
      });
    } finally {
      fake.cleanup();
    }
  });

  await check(
    "the merge argv over a real spawn: head pin, --how, --subject as one word, --delete-branch, pinned pair last",
    async () => {
      const fake = mkTehasFake([{ key: "change merge 17", stdout: tehasOkText({ merged: true }) }]);
      try {
        await withEnv(fake.env, async () => {
          const forge = createTehasForge(det, { visibility });
          await forge.prMerge(17, OID, "squash", "feat: landed the thing");
          assert(
            JSON.stringify(fake.calls()[0]?.argv) ===
              JSON.stringify([
                "change",
                "merge",
                "17",
                "--head-commit",
                OID,
                "--how",
                "squash",
                "--subject",
                "feat: landed the thing",
                "--delete-branch",
                "--json",
                "--forge",
                "1",
              ]),
            `full merge argv, one word each: ${JSON.stringify(fake.calls()[0]?.argv)}`,
          );
        });
      } finally {
        fake.cleanup();
      }
    },
  );

  await check(
    "a call no row answers exits 9 and surfaces as unread — never an empty answer",
    async () => {
      const fake = mkTehasFake([]);
      try {
        await withEnv(fake.env, async () => {
          const forge = createTehasForge(det, { visibility });
          try {
            await forge.ciRun(901);
            throw new Error("expected a refusal");
          } catch (e) {
            assert(e instanceof Error, "refusal is an Error");
            if (e instanceof Error) {
              assert(
                e.name === "TehasForgeError" && (e as Error & { kind?: string }).kind === "unread",
                `unknown call reads as unread: ${e.name}/${String((e as Error & { kind?: string }).kind)}`,
              );
            }
          }
          assert(
            fake.calls().length === 1,
            `the unknown call is still logged: ${JSON.stringify(fake.calls())}`,
          );
          assert(
            fake.calls()[0]?.argv[0] === "run" && fake.calls()[0]?.argv[1] === "view",
            `logged argv: ${JSON.stringify(fake.calls()[0]?.argv)}`,
          );
        });
      } finally {
        fake.cleanup();
      }
    },
  );

  await check(
    "a host-failure envelope over a real spawn still arrives as its classified refusal",
    async () => {
      const fake = mkTehasFake([
        { key: "blueprint view 7", stdout: tehasFailText("not-found", undefined, "gone"), exit: 1 },
      ]);
      try {
        await withEnv(fake.env, async () => {
          const forge = createTehasForge(det, { visibility });
          try {
            await forge.issueView(7);
            throw new Error("expected a refusal");
          } catch (e) {
            assert(
              e instanceof Error && (e as Error & { kind?: string }).kind === "not-found",
              `not-found survives the transport: ${String((e as Error & { kind?: string }).kind)}`,
            );
            if (e instanceof Error)
              assert(e.message.includes("not found"), `sentence: ${e.message.slice(0, 80)}`);
          }
        });
      } finally {
        fake.cleanup();
      }
    },
  );

  await check(
    "the three list reads carry --limit with its value ADJACENT — a pair, not two loose tokens",
    async () => {
      const fake = mkTehasFake([
        { key: "ticket recent", stdout: tehasOkText({ tickets: [] }) },
        { key: "blueprint search", stdout: tehasOkText({ issues: [] }) },
        { key: "change list", stdout: tehasOkText({ changes: [] }) },
      ]);
      try {
        await withEnv(fake.env, async () => {
          const forge = createTehasForge(det, { visibility });
          await forge.issueListRaw();
          await forge.issueSearchRaw("widget");
          await forge.prListRaw();
          const calls = fake.calls();
          assert(calls.length === 3, `three list reads ran: ${JSON.stringify(calls)}`);
          for (const [i, nounVerb] of [
            "ticket recent",
            "blueprint search",
            "change list",
          ].entries()) {
            const argv = calls[i]?.argv ?? [];
            const at = argv.indexOf("--limit");
            assert(
              at >= 0 && argv[at + 1] === String(FORGE_LIST_LIMIT),
              `${nounVerb}: --limit ${FORGE_LIST_LIMIT} must be one adjacent pair, not two loose tokens: ${JSON.stringify(argv)}`,
            );
          }
        });
      } finally {
        fake.cleanup();
      }
    },
  );

  await check(
    "a row exit with no envelope arrives classified by its code alone, through the real execp rejection",
    async () => {
      const fake = mkTehasFake([
        { key: "run view 901", stdout: "", exit: 4, stderr: "sign in first\n" },
      ]);
      try {
        await withEnv(fake.env, async () => {
          const forge = createTehasForge(det, { visibility });
          try {
            await forge.ciRun(901);
            throw new Error("expected a refusal");
          } catch (e) {
            assert(
              e instanceof Error && (e as Error & { kind?: string }).kind === "signed-out",
              `the exit code alone classifies the refusal: ${e instanceof Error ? e.message : String(e)}`,
            );
            if (e instanceof Error) {
              assert(
                (e as Error & { exitCode?: number }).exitCode === 4,
                "the summary exit rides along",
              );
              assert(
                e.message.includes("sign in first"),
                `the stderr line arrives over the real pipe: ${e.message.slice(0, 140)}`,
              );
            }
          }
          assert(fake.calls().length === 1, "the call reached the CLI");
        });
      } finally {
        fake.cleanup();
      }
    },
  );

  forgeExitCode("tehas argv fidelity OK");
}

void main();
