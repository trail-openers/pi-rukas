/**
 * lean-dispatch-child-env — the one sink the build fixture uses to record what a dispatch stamped onto its
 * child.
 *
 * A companion extension renders its wording from the CHILD's environment, so the fact that matters is what the
 * dispatch handed down (`SpawnOptions.env`), not what the dispatching process itself reads: a site that deleted
 * its stamp leaves the parent's own reading untouched and the child unstamped, which no prompt assertion can
 * see. One implementation, so the same field name is one edit when `SpawnOptions` changes.
 */

/** One dispatch's environment additions, as the seam received them; `undefined` when it received none. */
export type DispatchChildEnv = Readonly<Record<string, string>>;

/** What a fixture's fake dispatch was handed as its child's env, in dispatch order. */
export type ChildEnvSink = (DispatchChildEnv | undefined)[];

/** Record one dispatch's env additions, when the case asked to see them. */
export function recordDispatchChildEnv(
  sink: ChildEnvSink | undefined,
  env: DispatchChildEnv | undefined,
): void {
  sink?.push(env);
}
