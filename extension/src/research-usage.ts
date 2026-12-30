/**
 * research-usage — public usage helpers for /research.
 *
 * The dispatch wrapper lives in research-driver.ts so this module remains a
 * usage reader rather than another dispatch site. Re-export the helpers here
 * for callers that use the original module path.
 */
export {
  type ResearchDispatchRecord,
  collectResearchUsage,
  hasResearchTranscriptEvidence,
  plannedResearchDispatches,
  researchDispatchLabel,
} from "./research-usage-core.ts";
export { trackResearchDispatch } from "./research-driver.ts";
