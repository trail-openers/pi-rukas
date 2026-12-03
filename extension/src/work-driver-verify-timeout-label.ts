/**
 * The tag that leads a failure string for a verify run the clock killed.
 *
 * Its own leaf because three modules read it and one writes it: the sentence
 * composer (`work-driver-verify-timeout-failure.ts`), the cap router and the
 * handoff explainer, which key the `verify-timeout:<step>` cap on this marker
 * being present in the string they were handed. A shared literal is the only way
 * the writer and the readers cannot drift apart.
 */
export const VERIFY_TIMEOUT_LABEL = "[verify-timeout]";
