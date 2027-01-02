/**
 * Select the GitLab lens-disclosure transport at call time.
 *
 * The default is the forge layer's MR-notes API, which sends the body file's
 * contents with an explicit JSON content type. The literal `"0"` is retained
 * only as a byte-pinned comparison baseline for the former `mr note` command;
 * every other value, including an unset variable, selects the API.
 */
export function glabLensDisclosureApiEnabled(): boolean {
  return process.env.PI_ENSEMBLE_GLAB_LENS_DISCLOSURE_API !== "0";
}
