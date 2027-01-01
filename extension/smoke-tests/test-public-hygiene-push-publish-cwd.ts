/**
 * A push's directory must not become the directory of a later publish surface.
 * The later `gh` process resolves its relative body file from its own segment.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  readPublicDenylist,
  resetDenylistCacheForTests,
} from "../src/public-denylist.ts";
import {
  registerPublicHygieneGuard,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import type { ExecFn } from "../src/worktree.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const PUSH = ["pu", "sh"].join("");
const TERM = ["example", "private", "host"].join("-");
const dir = mkdtempSync(path.join(tmpdir(), "hygiene-publish-cwd-"));
const extension = path.join(dir, "extension");
mkdirSync(extension);
const denylist = path.join(dir, "denylist");
writeFileSync(denylist, `# comment\n${TERM}\n`, "utf8");

const exec: ExecFn = async (_command, opts) => ({
  stdout: opts?.argv?.[0] === "rev-parse" ? `${dir}\n` : "",
});
type Handler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;
const handlers: Handler[] = [];
const pi = {
  on(event: string, handler: Handler) {
    if (event === "tool_call") handlers.push(handler);
  },
} as unknown as ExtensionAPI;
resetPublicHygieneRegistrationForTests();
resetDenylistCacheForTests();
registerPublicHygieneGuard(pi, {
  execFn: exec,
  readDenylist: () =>
    readPublicDenylist({ PI_ENSEMBLE_PUBLIC_DENYLIST: denylist } as NodeJS.ProcessEnv),
});

const rootBody = path.join(dir, "package.json");
const extensionBody = path.join(extension, "package.json");
const command = `git -C ${extension} ${PUSH} https://example.invalid/o/r.git main && gh pr create --body-file package.json`;

try {
  writeFileSync(rootBody, `{"private":"${TERM}"}\n`, "utf8");
  writeFileSync(extensionBody, '{"private":"clean"}\n', "utf8");
  const dirtyRoot = await handlers[0]?.(
    { toolName: "bash", input: { command } },
    { cwd: dir },
  );
  assert(dirtyRoot?.block === true, "the later gh publish reads the root package.json");
  assert(
    (dirtyRoot?.reason ?? "").includes("denylist line 2"),
    "the refusal comes from the file gh actually publishes",
  );

  writeFileSync(rootBody, '{"private":"clean"}\n', "utf8");
  writeFileSync(extensionBody, `{"private":"${TERM}"}\n`, "utf8");
  const dirtyExtension = await handlers[0]?.(
    { toolName: "bash", input: { command } },
    { cwd: dir },
  );
  assert(
    dirtyExtension === undefined,
    "a private term only in the push directory's package.json is not read as the gh body",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exit);
