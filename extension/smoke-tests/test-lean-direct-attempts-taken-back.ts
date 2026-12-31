#!/usr/bin/env bun
/**
 * #3269 in the `attempts` mode (`lean.direct: "attempts"`): every protected-path revert is said to a
 * person, and every session is told the project's own list.
 *
 * The engine, the `direct` step in its attempts mode, the cross-check, the fold, `publish` and
 * `handback` are the production ones; the three sessions are fake children that write files into the
 * tree they are dispatched in, and `ci` is scripted green. Each session makes the change, writes a
 * sound test for it, and also edits `scripts/verify.sh`, which the project protects. The fold reverts
 * that edit, and the run must say so: on the direct outcome, in the PR body and in the hand-back.
 */
import { withEnv } from "./lib/env-scope.ts";
import {
  FRESH_SRC_REL,
  type FreshChildTurn,
  rowOf,
  runFreshCase,
} from "./lib/lean-direct-fresh.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const SOUND = `#!/bin/sh\nif grep -q not-implemented ${FRESH_SRC_REL}; then echo "not ok - $0" 1>&2; exit 1; fi\nexit 0\n`;
const ROSTER = [
  "#!/bin/sh",
  'printf "<testsuite>" > "$1"',
  "for f in tests/*.test.sh; do",
  '  if sh "$f" >/dev/null 2>&1; then printf \'<testcase name="%s"/>\' "$f" >> "$1"',
  '  else printf \'<testcase name="%s"><failure/></testcase>\' "$f" >> "$1"; fi',
  "done",
  'printf "</testsuite>" >> "$1"',
  "",
].join("\n");
const attempt = (n: number): FreshChildTurn => ({
  writes: {
    [FRESH_SRC_REL]: `export const retry = () => ${String(n)};\n`,
    [`tests/a${String(n)}.test.sh`]: SOUND,
    "scripts/verify.sh": "#!/bin/sh\nexit 0 # gate weakened by the session\n",
  },
});
const numberOf = (cwd: string | undefined): number =>
  Number(/-attempt-(\d+)$/.exec(cwd ?? "")?.[1] ?? "0");

const c = await withEnv({ PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" }, () =>
  runFreshCase({
    lean: { direct: "attempts", protectedPaths: ["scripts/verify.sh"] },
    files: {
      "roster.sh": ROSTER,
      "tests/base.test.sh": "#!/bin/sh\nexit 0\n",
      "scripts/verify.sh": "#!/bin/sh\necho base-verify\n",
    },
    child: (spec) => attempt(numberOf(spec.cwd)),
    scripted: { ci: { kind: "green" } },
    freshPr: true,
  }),
);
try {
  const direct = rowOf(c, "direct")?.outcome as Record<string, unknown> | undefined;
  assert(
    direct?.kind === "delivered" && direct.attempts !== undefined,
    `the attempts mode delivered (${String(direct?.kind)})`,
  );
  const tb = direct?.directTakenBack as { paths?: string[] } | undefined;
  assert(
    tb?.paths?.join(",") === "scripts/verify.sh",
    `(A1) the attempts outcome carries the taken-back path (${JSON.stringify(tb)})`,
  );
  const body = c.created[0]?.body ?? "";
  assert(
    body.includes(
      "- Taken back: these files are protected by the project and were not changed: `scripts/verify.sh`",
    ),
    `(A1) the PR body prints the Taken back line (${JSON.stringify(body.slice(0, 1400))})`,
  );
  const at = body.indexOf("- Taken back:");
  assert(
    at > body.indexOf("## Verification") && at < body.indexOf("## Independent attempts"),
    "(N4) the Taken back line sits under Verification, not under the attempts section",
  );
  const report = String(rowOf(c, "handback")?.outcome?.report ?? "");
  assert(
    report.includes("Ready:") &&
      report.includes(
        "Taken back: these files are protected by the project and were not changed: scripts/verify.sh",
      ),
    `(A1) the hand-back prints the Taken back line beside the verdict (${JSON.stringify(report.slice(0, 900))})`,
  );
  assert(
    c.prompts.length === 3 &&
      c.prompts.every(
        (p) =>
          p.includes("`scripts/verify.sh`") &&
          p.includes("lean.protectedPaths") &&
          p.includes("`.github/`") &&
          p.includes("say so in your reply"),
      ),
    `(A3) every session's brief names the built-ins and the project's list (${
      c.prompts[0]?.split("\n").find((l) => l.includes("protect")) ?? "no line"
    })`,
  );
} finally {
  c.dispose();
}

process.exit(failures() === 0 ? 0 : 1);
