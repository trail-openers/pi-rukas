/**
 * gl-issue-create-switch — the ONE reader of the switch that decides how the
 * adapter builds `glab issue create`.
 *
 * The builder that shipped emitted the shell string
 * `glab issue create -t <title> -d '@<bodyFile>' …`. `glab issue create` has no
 * `@file` convention: its `-d/--description` help reads
 * "Issue description. Set to "-" to open an editor", and the only `@`-expanding
 * field flags live on `glab api` (`-F/--field`, per `glab api --help`: "If the
 * value starts with `@`, the rest of the value is interpreted as a filename to
 * read the value from"). The temp path the adapter handed it was its own scratch
 * file, so every GitLab issue the drivers filed carried
 * `@/tmp/forge-create-<title>-XXXXXX/body.md` as its description — silently, since
 * glab accepted the literal text, answered 201 and printed a URL the mapper parsed
 * into a real issue number.
 *
 * On (the default) the create is built as argv of the flags the subcommand lists,
 * with the body as ONE argv element of the inline `-d` — the same transport
 * `glab mr create` uses (#2342). `-d` rather than `--description-file` because
 * every version in range lists `-d`, while `--description-file` arrived in 1.115.0
 * and is refused on older builds (the floor is 1.89.0).
 *
 * `"0"` puts the pre-fix shell string back byte for byte — including its
 * `@`-prefixed `-d` — for an operator whose cycle needs to be compared against the
 * known-broken baseline while the GitLab fix is under review. Only the literal
 * `"0"` turns it off; unset and any other value leave it on.
 *
 * The env var is read at CALL time, not at module load: the smoke tests pin both
 * arms in one bun process, and a load-time read would report the first value for
 * both and let the suite agree with itself.
 */

/** Whether `glab issue create` is built on the argv path (`true`) or the pre-fix shell string (`false`). */
export function glabIssueCreateArgvEnabled(): boolean {
  return process.env.PI_ENSEMBLE_GLAB_ISSUE_CREATE !== "0";
}
