import type { Forge } from "../forge.ts";
import { reviewedDigestOf } from "../plan-filing-claim.ts";
import { fileIssue, getPlanForge, planForgeFor } from "../plan-filing.ts";
import type { PlanOriginal } from "../plan-original.ts";
import { markerLineOf } from "../plan-provenance.ts";
import { resolvePlanGitCommonDir } from "../plan-target.ts";
import type { PlanTemplate } from "../plan-template.ts";
import { homePathPublicTextFailure, preparePlanText, validateFinalSpec } from "../plan-validate.ts";
import { EXIT } from "./exit-code.ts";
import {
  type PlanSession,
  sessionContext,
  sessionProvenance,
  writeSession,
} from "./plan-session.ts";
import type { VerbContext, VerbOutcome } from "./verb.ts";

type TemplateResult = PlanTemplate | undefined | { error: string };
type OriginalResult = PlanOriginal | undefined | { error: string };

function refused(code: string, message: string, extra: Record<string, unknown> = {}): VerbOutcome {
  return {
    exitCode: EXIT.refused,
    doc: {
      subcommand: "plan",
      mode: "turn",
      status: "refused",
      error: { code, message },
      ...extra,
    },
  };
}

/** File the plan the last turn showed, once, after the same public-text scrub. */
export async function confirmPlanTurn(
  dir: string,
  s: PlanSession,
  ctx: VerbContext,
  sessionTemplate: (session: PlanSession) => TemplateResult,
  sessionOriginal: (session: PlanSession) => OriginalResult,
): Promise<VerbOutcome> {
  const session = { id: s.id, turn: s.turn };
  if (s.filed) return filedOutcome(s, { alreadyFiled: true });
  const shown = s.shown;
  if (!shown || s.pending?.status !== "shown") {
    return refused("nothing-to-confirm", "the last turn showed no plan to confirm", { session });
  }
  const template = sessionTemplate(s);
  if (template && "error" in template)
    return refused("template-invalid", template.error, { session });
  const original = sessionOriginal(s);
  if (original && "error" in original)
    return refused("original-invalid", original.error, { session });
  const digestInput = {
    provenance: sessionProvenance(s.id),
    template: template?.sha256,
    original: original?.sha256,
  };
  const hygiene = {
    repoRoot: ctx.repoRoot,
    gitCommonDir: await resolvePlanGitCommonDir(ctx.repoRoot),
    provenance: sessionProvenance(s.id),
    original,
  };
  // Check protected data and scrub before hashing: the digest must authorize
  // the exact bytes that will be filed, and a home-path refusal comes first.
  const prepared = preparePlanText(shown.title, shown.spec, hygiene);
  if (prepared.refused) return failedOutcome(s, homePathPublicTextFailure());
  const filingTitle = prepared.title;
  const filingSpec = prepared.body;
  const filingDigest = reviewedDigestOf(filingTitle, filingSpec, digestInput);
  if (filingDigest !== shown.digest) {
    return refused("shown-plan-changed", "the recorded plan no longer matches what was shown", {
      session,
    });
  }
  const check = validateFinalSpec(
    filingTitle,
    filingSpec,
    sessionContext(s),
    original?.sha256,
    hygiene,
  );
  if (!check.ok) {
    return failedOutcome(s, { reason: "draft-invalid", detail: check.problems.join("; ") });
  }
  const forge = await (getPlanForge() ?? (() => planForgeFor(ctx.repoRoot)))();
  if (s.filing) {
    // An earlier confirm was cut off and may have filed: look before filing again, and fail
    // closed when the forge cannot answer.
    const search = await filedBySession(forge, s.id);
    if ("error" in search) {
      return failedOutcome(s, {
        reason: "filing-unverified",
        detail: `an earlier confirm of this session may have filed it, and the forge could not be searched to check (${search.error}); nothing was filed`,
      });
    }
    const same = search.hits.find((h) => h.title === filingTitle);
    if (same && s.filing.digest === filingDigest) {
      s.shown = { ...shown, title: filingTitle, spec: filingSpec, digest: filingDigest };
      s.filed = {
        url: same.url,
        number: same.number,
        at: new Date().toISOString(),
        digest: filingDigest,
      };
      s.filing = undefined;
      await writeSession(dir, s);
      ctx.host.sendUserMessage(`plan: session ${s.id} had already filed ${same.url}`, {
        deliverAs: "steer",
      });
      return filedOutcome(s, { recovered: true });
    }
    const earlier = search.hits[0];
    if (earlier) {
      return refused(
        "earlier-plan-filed",
        `an earlier plan of this session was filed as ${earlier.url}; nothing was filed`,
        { session, url: earlier.url },
      );
    }
    s.filing = undefined;
  }
  if (!forge) {
    await writeSession(dir, s);
    return failedOutcome(s, { reason: "forge-unresolved" });
  }
  s.filing = { startedAt: new Date().toISOString(), digest: filingDigest };
  await writeSession(dir, s);
  const r = await fileIssue(
    ctx.repoRoot,
    filingTitle,
    filingSpec,
    () => Promise.resolve(forge),
    {},
    s.descriptor,
  );
  if (r.url) {
    s.shown = { ...shown, title: filingTitle, spec: filingSpec, digest: filingDigest };
    s.filed = { url: r.url, number: r.number, at: new Date().toISOString(), digest: filingDigest };
    s.filing = undefined;
    await writeSession(dir, s);
    ctx.host.sendUserMessage(`plan: session ${s.id} filed ${r.url}`, { deliverAs: "steer" });
    // #2940: the issue exists even when the full-text comment did not land, so the
    // session records it as filed and the outcome names what is missing. Re-running
    // this confirm would file a second issue.
    return filedOutcome(s, r.failure ? { filing: r.failure } : {});
  }
  // The create call failed, but it may have created the issue: the marker stays.
  return failedOutcome(s, r.failure ?? { reason: "empty-url" });
}

/** The issues whose body carries this session's provenance marker. */
async function filedBySession(
  forge: Forge | undefined,
  id: string,
): Promise<{ hits: { url: string; number: number; title: string }[] } | { error: string }> {
  if (!forge) return { error: "no forge resolved" };
  const marker = markerLineOf(sessionProvenance(id));
  try {
    const rows = await forge.issueSearch(id, { allStates: true });
    const hits: { url: string; number: number; title: string }[] = [];
    for (const row of rows) {
      const issue = await forge.issueView(row.number);
      if (issue.body?.includes(marker) && issue.url) {
        hits.push({ url: issue.url, number: issue.number, title: issue.title });
      }
    }
    return { hits };
  } catch (err) {
    return { error: (err as Error).message.split("\n")[0] ?? "search failed" };
  }
}

function filedOutcome(s: PlanSession, extra: Record<string, unknown>): VerbOutcome {
  return {
    exitCode: EXIT.merged,
    doc: {
      subcommand: "plan",
      mode: "turn",
      exitCode: EXIT.merged,
      status: "filed",
      filed: true,
      session: { id: s.id, turn: s.turn },
      title: s.shown?.title,
      url: s.filed?.url,
      issueUrl: s.filed?.url,
      ...(s.filed?.number !== undefined ? { issueNumber: s.filed.number } : {}),
      ...extra,
    },
  };
}

function failedOutcome(s: PlanSession, failure: { reason: string; detail?: string }): VerbOutcome {
  const clarification = failure.reason === "stub-title";
  const policySkip = failure.reason === "home-path-in-public-text";
  const exitCode = clarification ? EXIT.clarification : EXIT.refused;
  return {
    exitCode,
    doc: {
      subcommand: "plan",
      mode: "turn",
      exitCode,
      status: clarification ? "stub-title" : policySkip ? "policy-skip" : "failed",
      filed: false,
      session: { id: s.id, turn: s.turn },
      failure,
    },
  };
}
