/**
 * Reading back the ONE fragment a push-source refusal printed.
 *
 * `public-hygiene-push-source.ts` composes its refusal out of fragments it judged
 * (`judge`) — the source, the directory, git's own output, the read's own sentence —
 * and a test that asserts `WITHHELD_NAME` appears somewhere in the sentence proves
 * nothing: every arm can print that phrase for a reason unrelated to the fragment
 * under test. The assertion that means something is "the fragment printed BETWEEN
 * these two phrases this module owns is the withheld phrase". This helper is that
 * extraction, shared by the two push-source suites so they cannot drift to different
 * definitions of "which fragment did this refusal print".
 *
 * Used by: `test-public-hygiene-push-source-refusal.ts`,
 * `test-public-hygiene-push-source-generic.ts`.
 */
export const between = (t: string, open: string, close: string): string => {
  const at = t.indexOf(open);
  const rest = at < 0 ? "" : t.slice(at + open.length);
  const stop = rest.indexOf(close);
  return stop < 0 ? rest : rest.slice(0, stop);
};
