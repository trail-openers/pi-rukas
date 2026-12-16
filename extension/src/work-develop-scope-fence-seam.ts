/**
 * work-develop-scope-fence-seam — the issue-fenced scope-lift question, kept
 * after the classic driver's removal (#1405, epic #1642; classic caller gone
 * with the step table in #2950).
 *
 * The develop-gate fence still records an `issue-fenced` hit — a path the
 * planner fenced out that no sibling declared — and the gate still stands on
 * it. What the classic driver used to supply was the lift: one seam question
 * per hit, asked through `shadowDecide` and NEVER acted on (a shadow call
 * cannot change a verdict, whatever `PI_ENSEMBLE_DECISION_MODE_SCOPE_FENCE`
 * says). With the classic step table deleted, nothing in production assembles
 * a `CycleContext` and no `pipelineState.issueBodyArtifact` is ever written,
 * so this module ships no caller: it keeps the seam's owner alive for the
 * registry contract (`decision-seam-registry.ts` admits no caller-less seam)
 * and for the day a lift is wired again. The Test-surface rule precheck the
 * classic gate acted on is deliberately NOT restored: it was classic-gate
 * behaviour, and re-adding an acting path with no gate to feed it would be
 * dead enforcement, not a seam.
 *
 * The question is asked only when a usable issue body exists: the body is the
 * cached artifact, written from `gh issue view`, never by a cycle agent. A
 * missing or empty body asks nothing: the fence stands. A grouped cycle is
 * never asked — the cached body is the primary issue's only, so an answer
 * could not be attributed to a workstream's own issue.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import type { DecideRequest } from "./decision-seam.ts";
import { shadowDecide } from "./decision-shadow.ts";
import { flattenIssueText } from "./text-flatten.ts";
import { trace } from "./trace.ts";
import type { CycleContext } from "./work-driver-context.ts";
import { isProtectedPath } from "./work-driver-doctrine.ts";
import { isTestPath } from "./work-driver-plan-paths.ts";
import { type WorkState, workStateDir } from "./workflow-state.ts";

/**
 * The three issue-body sections a fence lift may be justified by. Split out of
 * `sliceMarkdownSection`'s home with the classic plan parser (#2950): the
 * sections are read from the body by plain section headings, no parser needed.
 */
export interface IssueSections {
  testSurface: string;
  references: string;
  acceptanceCriteria: string;
}

/** One `## <heading>` section's body, or undefined. Headings match case-insensitively. */
function sliceSection(body: string, heading: string): string | undefined {
  const lines = body.split("\n");
  const open = new RegExp(`^##\\s+${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "i");
  const stop = /^##\s/;
  const collected: string[] = [];
  let inSection = false;
  for (const line of lines) {
    if (inSection) {
      if (stop.test(line)) break;
      collected.push(line);
      continue;
    }
    if (open.test(line.trimEnd())) inSection = true;
  }
  return inSection ? collected.join("\n").trim() : undefined;
}

export function issueSections(body: string): IssueSections {
  return {
    testSurface: sliceSection(body, "Test surface") ?? "",
    references: sliceSection(body, "References") ?? "",
    acceptanceCriteria: sliceSection(body, "Acceptance criteria") ?? "",
  };
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A bullet that forbids, or only asks to verify, the path it names. The test
 * surface describes what to verify, so a path in such a bullet is not a request
 * to change it (heuristic; the rule admits only bullets that read as a change).
 */
const NON_CHANGE =
  /\b(must not|must still|should not|shall not|do not|don't|does not|not change|no change|unchanged|remain|still pass|must pass|existing behaviou?r)\b/i;

/**
 * The flattened Test-surface bullet that names `file`, or undefined. The path is
 * a standalone token: `extension/x/test-a.ts` does not name `test-a.ts`, so the
 * characters around the match may not be path characters. A `./` spelling names
 * the same file and is stripped before the match. A bullet matching NON_CHANGE
 * is skipped: naming a file to pin it is not asking for a change to it.
 */
export function testSurfaceNames(testSurface: string, file: string): string | undefined {
  // An empty pattern matches every line, so an empty or blank path names nothing.
  if (file.trim() === "") return undefined;
  const token = new RegExp(`(?<![\\w./-])${escapeRegExp(file)}(?![\\w./-])`);
  for (const raw of testSurface.split("\n")) {
    if (!/^\s*[-*]\s/.test(raw)) continue;
    const line = flattenIssueText(raw).replace(/(^|[\s`(])\.\//g, "$1");
    if (token.test(line) && !NON_CHANGE.test(line)) return line.replace(/^[-*]\s+/, "");
  }
  return undefined;
}

/** The seam's question and state for one fenced path. Evidence is the three sections only. */
export function scopeFenceRequest(sections: IssueSections, file: string): DecideRequest {
  return {
    question: `May this workstream change ${file}, given the issue body?`,
    state: {
      path: file,
      fence: "issue-fenced",
      testSurface: sections.testSurface,
      references: sections.references,
      acceptanceCriteria: sections.acceptanceCriteria,
    },
    rule: "false",
    evidence: {
      texts: [
        { name: "Test surface", text: flattenIssueText(sections.testSurface) },
        { name: "References", text: flattenIssueText(sections.references) },
        {
          name: "Acceptance criteria",
          text: flattenIssueText(sections.acceptanceCriteria),
        },
      ],
    },
  };
}

/**
 * The cached composite issue text (`"<title>\n\n<body>"`, written by the explore
 * step from `gh issue view` — never by a cycle agent), or undefined when there
 * is none or it is empty. The artifact must lie inside `<repoRoot>/.pi/work-state/`
 * (where `writeDispatchArtifact` writes it); anything else is refused, because the
 * body is the authority a reviewer or a fence lift is asked to trust.
 *
 * Exported: this is the ONE reader of `pipelineState.issueBodyArtifact` for
 * anything that prints the issue into a child's brief. A second reader would be
 * a second containment rule, and the one that was missing it printed the file
 * PATH in place of the text.
 */
export function readCachedBody(
  repoRoot: string,
  artifactPath: string | undefined,
): string | undefined {
  if (!artifactPath) return undefined;
  const stateDir = workStateDir(repoRoot);
  const file = path.resolve(repoRoot, artifactPath);
  const rel = path.relative(stateDir, file);
  if (rel === "" || rel.split(path.sep)[0] === ".." || path.isAbsolute(rel)) {
    trace(`scope-fence: issue body artifact ${file} is outside ${stateDir}; refused`);
    return undefined;
  }
  try {
    const body = readFileSync(file, "utf8");
    return body.trim() ? body : undefined;
  } catch (err) {
    // A missing artifact is the normal "explore never ran" case and stays silent.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    trace(`scope-fence: could not read issue body ${file}: ${(err as Error).message}`);
    return undefined;
  }
}

/** One admitted lift: the pair, and the Test-surface line that justified it. */
export type FenceLift = { workstreamId: string; file: string; line: string };

/**
 * At most this many model asks per develop gate, the same cap the open-point
 * gate uses: a fence with many hits must not become a model call per path.
 */
const MAX_SHADOW_ASKS = 5;

/**
 * The develop gate's lift for an issue-fenced hit: `(workstreamId, file) → admitted`.
 * Each pair is judged on its own, so a second fenced file from the same workstream
 * still fails. The caller admits only a file that exactly one workstream changed,
 * so the same file fenced on a sibling workstream still fails. An admitted
 * precheck is pushed to `lifts` (the caller records it as a `fence-lifted` event).
 * A grouped cycle and a cycle with no usable body lift nothing and ask nothing.
 */
export function scopeFenceLift(
  ctx: CycleContext,
  state: WorkState,
  lifts?: FenceLift[],
): (workstreamId: string, file: string) => boolean {
  const repoRoot = ctx.repoRoot;
  const issues = state.issues ?? [state.issue];
  const grouped = issues.length !== 1;
  const body = grouped
    ? undefined
    : readCachedBody(repoRoot, state.pipelineState.issueBodyArtifact);
  const sections = body === undefined ? undefined : issueSections(body);
  const asked = new Set<string>();
  let asks = 0;
  let capTraced = false;
  let skipTraced = false;
  return (workstreamId, file) => {
    // A protected path is never lifted, by the rule or the model.
    if (isProtectedPath(file)) return false;
    if (sections === undefined) {
      if (!skipTraced) {
        skipTraced = true;
        trace(
          grouped
            ? `scope-fence: grouped cycle (${issues.length} issues); the Test-surface precheck is skipped, the fence stands`
            : "scope-fence: no usable issue body; the Test-surface precheck is skipped, the fence stands",
        );
      }
      return false;
    }
    // Only a test file is liftable by the rule (see the module doc).
    const named = isTestPath(file) ? testSurfaceNames(sections.testSurface, file) : undefined;
    if (named !== undefined) {
      lifts?.push({ workstreamId, file, line: named });
      trace(`fence lifted by the issue's Test surface: ${workstreamId} may change ${file}`);
      return true;
    }
    const key = `${workstreamId}\0${file}`;
    if (asked.has(key)) return false;
    if (asks >= MAX_SHADOW_ASKS) {
      if (!capTraced) {
        capTraced = true;
        trace(
          `scope-fence: ${MAX_SHADOW_ASKS} shadow asks reached for this develop gate; further fenced paths are not asked`,
        );
      }
      return false;
    }
    asked.add(key);
    asks++;
    void shadowDecide("scope-fence", scopeFenceRequest(sections, file), {
      repoRoot,
      issues,
    })
      .then((d) => {
        // One trace line per asked hit: the answer, or the abstain when none came back.
        // The record carries the verbatim check; the path condition is not in it,
        // so the trace states whether the quote names the path too.
        const verdict = d?.model
          ? `model ${d.model.answer}; quote ${(d.model.quote ?? "").includes(file) ? "names" : "does not name"} the path; evidence ${d.evidence?.passed ? "verified" : "not verified"}`
          : "model abstained";
        trace(`scope-fence (shadow, not acted on): ${workstreamId} ${file} — ${verdict}`);
      })
      .catch((err: unknown) => {
        trace(
          `scope-fence (shadow, not acted on) failed for ${workstreamId} ${file}: ${String(err)}`,
        );
      });
    return false;
  };
}
