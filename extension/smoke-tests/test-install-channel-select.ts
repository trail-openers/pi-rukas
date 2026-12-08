#!/usr/bin/env bun
/**
 * Release-tag selection (#2919) — which tag the release channel installs.
 *
 * A release tag is `v` + three numeric components, the grammar release-please
 * publishes. The numeric filter is the whole point: any hand-added tag outside
 * that grammar (for example `v9`, `v1.2`, `v1.2.3-rc1`) would win a `v*` prefix
 * match or a plain version sort, and one of those would then be installed as the
 * release. The selector compares the three numeric components itself rather than
 * delegating to `sort -V` or `git --sort=-v:refname`: those order the names they
 * are given, so a bare `v9` sorts before `v1.0.0` (`git for-each-ref
 * --sort=-v:refname refs/tags/v9 refs/tags/v1.0.0` answers `v9` — the synthetic
 * tag the rows build is where that is measured), and neither can reject
 * `v1.2.3-rc1`, `v1` or `v1.2`. `v0.10.0` beating `v0.9.0` is the row the
 * numeric compare has to get right.
 *
 * Each behavioural row is paired with the mutant that must go red on it
 * (AGENTS.md §6). The mutants are built here by rewriting the extracted source,
 * so they cannot drift from the function they mutate.
 */

import {
  bash,
  extractFn,
  makeAssert,
  newestReleaseTag,
  put,
  runGit,
  seedRepo,
} from "./lib/install-channel-fixture.ts";

const { assert, failed } = makeAssert();

/** Rewrite one extracted function, and refuse to build a mutant that matched
 * nothing — a mutant that silently equals production is a green row that tested
 * nothing. */
function mutateFn(name: string, edits: [string, string][], label: string): string {
  let body = extractFn(name);
  for (const [from, to] of edits) {
    if (!body.includes(from)) {
      throw new Error(`mutant ${label}: pattern not found in ${name}() — ${from}`);
    }
    body = body.replace(from, to);
  }
  return body;
}

/** Run a rewritten selector over `dir`. */
function selectWith(body: string, dir: string) {
  return bash(`${body}\nnewest_release_tag`, dir);
}

// ------------------------------------------------------- behavioural rows

{
  // v0.10.0 must beat v0.9.x — the row a component compare gets wrong when it
  // treats the version as one string.
  const { dir } = seedRepo("order", 2, [
    { name: "v0.9.0", at: 1 },
    { name: "v0.10.0", at: 2 },
    { name: "v0.9.1-rc1", at: 2 },
  ]);
  const r = newestReleaseTag(dir);
  assert(
    r.status === 0 && r.out.startsWith("v0.10.0\t"),
    `newest tag wins over a lower one (got ${JSON.stringify(r.out)})`,
  );
  assert(
    (r.out.split("\t")[1] ?? "").length === 40,
    "the selector reports the tag's own commit, not just its name",
  );
}

{
  // The highest version is not the newest commit, so "highest tag" and "newest
  // commit" cannot be the same code path.
  const { dir } = seedRepo("nonmonotonic", 2, [
    { name: "v1.0.0", at: 1 },
    { name: "v0.9.0", at: 2 },
  ]);
  const r = newestReleaseTag(dir);
  assert(
    r.status === 0 && r.out.startsWith("v1.0.0\t"),
    `highest version wins regardless of commit order (got ${JSON.stringify(r.out)})`,
  );
}

{
  // Hand-added tags a `v*` prefix match would install instead.
  const { dir } = seedRepo("stray", 2, [
    { name: "v0.9.0", at: 1 },
    { name: "v1.0.0", at: 2 },
    { name: "v9", at: 2 },
    { name: "v1", at: 2 },
    { name: "v1.2", at: 2 },
  ]);
  const r = newestReleaseTag(dir);
  assert(
    r.status === 0 && r.out.startsWith("v1.0.0\t"),
    `a stray v9 / v1 / v1.2 is not a release version (got ${JSON.stringify(r.out)})`,
  );
}

{
  // The pre-release form is not a release either — and it is the only tag in the
  // repo, so a resolver that ignored the distinction would have to answer here
  // rather than fall through to a sibling tag.
  const { dir } = seedRepo("prerelease", 1, [{ name: "v1.2.3-rc1" }]);
  const r = newestReleaseTag(dir);
  assert(
    r.status === 1 && r.out === "",
    `a repo whose only v-tag is a pre-release has no release to install (got ${JSON.stringify(r.out)}, status ${r.status})`,
  );
}

{
  // A well-named tag whose object is not a commit is not a release either — the
  // shape where the tag object arrived without the commit it points at. The
  // selector must report it, never install it.
  const { dir } = seedRepo("blob-tag", 1, []);
  put(dir, "loose.txt", "not a commit\n");
  const blob = runGit(dir, ["hash-object", "-w", "loose.txt"]);
  runGit(dir, ["tag", "v3.0.0", blob]);
  const r = newestReleaseTag(dir);
  assert(
    r.status === 1 && r.out === "",
    `a tag that does not resolve to a commit is not a release (got ${JSON.stringify(r.out)}, status ${r.status})`,
  );
}

// ------------------------------------------------------------- mutant rows

{
  // Flip every comparison the selector makes, and start from the highest
  // possible score so the first candidate always wins: highest becomes lowest.
  const body = mutateFn(
    "newest_release_tag",
    [
      ["best_major=-1 best_minor=-1 best_patch=-1", "best_major=999999 best_minor=999999 best_patch=999999"],
      ['[[ "$major" -gt "$best_major" ]]', '[[ "$best_major" -gt "$major" ]]'],
      ['[[ "$minor" -gt "$best_minor" ]]', '[[ "$best_minor" -gt "$minor" ]]'],
      ['[[ "$patch" -gt "$best_patch" ]]', '[[ "$best_patch" -gt "$patch" ]]'],
    ],
    "oldest-tag",
  );
  const { dir } = seedRepo("mutant-oldest", 2, [
    { name: "v1.0.0", at: 1 },
    { name: "v0.9.0", at: 2 },
  ]);
  const r = selectWith(body, dir);
  assert(
    !(r.status === 0 && r.stdout.startsWith("v1.0.0")),
    `mutant: choosing the OLDEST tag fails this row (mutant answered ${JSON.stringify(r.stdout.trim())})`,
  );
}

{
  // A `v*` prefix match accepts the names production refuses. BASH_REMATCH is
  // empty for a name with no numeric parts, so the mutant reads the components as
  // zero rather than failing the arithmetic — that is the mutant's shape.
  // The prefix mutant keeps the component read alive by defaulting the three
  // numbers to zero — the shape a `v*` match really has, since BASH_REMATCH is
  // empty for a name with no numeric parts.
  const body = mutateFn(
    "newest_release_tag",
    [
      [
        'if [[ "$ref" =~ ^refs/tags/v([0-9]+)\\.([0-9]+)\\.([0-9]+)$ ]]; then\n      candidates+=',
        'if [[ "$ref" == refs/tags/v* ]]; then\n      candidates+=',
      ],
      [
        'major="${BASH_REMATCH[1]}"\n    minor="${BASH_REMATCH[2]}"\n    patch="${BASH_REMATCH[3]}"',
        'major="${BASH_REMATCH[1]:-0}"\n    minor="${BASH_REMATCH[2]:-0}"\n    patch="${BASH_REMATCH[3]:-0}"',
      ],
      [
        '[[ "${candidates[i]}" =~ ^v([0-9]+)\\.([0-9]+)\\.([0-9]+)$ ]] || continue',
        '[[ "${candidates[i]}" =~ ^v([0-9]+)\\.([0-9]+)\\.([0-9]+)$ ]] || true',
      ],
    ],
    "v*-prefix",
  );
  const { dir } = seedRepo("mutant-prefix", 1, [{ name: "v1.2.3-rc1" }, { name: "v9" }]);
  const r = selectWith(body, dir);
  assert(
    r.status === 0 && r.stdout.includes("v1.2.3-rc1"),
    `mutant: a v* prefix match accepts the pre-release tag the row refuses (mutant answered ${JSON.stringify(r.stdout.trim())})`,
  );
  const real = newestReleaseTag(dir);
  assert(real.status === 1, "the real selector refuses the same fixture the mutant accepts");
}

{
  // "Silence is never a pass": a resolver that reported success on an empty tag
  // list is the mutant this row exists to catch.
  const { dir } = seedRepo("mutant-empty", 1, []);
  const real = newestReleaseTag(dir);
  assert(
    real.status === 1 && real.out === "",
    `a repository with no tags at all yields no release (got status ${real.status})`,
  );
  const body = mutateFn(
    "newest_release_tag",
    [
      ['  [ "${#candidates[@]}" -gt 0 ] || return 1', '  : # the empty list is no longer a refusal'],
      ['  [ -n "$best" ] || return 1', '  if [ -z "$best" ]; then\n    printf "\\t\\n"\n    return 0\n  fi'],
    ],
    "empty-is-success",
  );
  const r = selectWith(body, dir);
  assert(
    r.status === 0,
    `mutant: reporting success on an empty tag list fails this row (mutant status ${r.status})`,
  );
}

{
  // The selector's pattern is matched against the FULL refname because the short
  // name is not unique: a branch whose last segment looks like a release version
  // prints the same short name as a tag, and a suffix-only match selects it as a
  // release the project never published. This is the row that pins the anchor.
  const { dir } = seedRepo("refname-lookalike", 3, [{ name: "v1.0.0", at: 1 }]);
  // `refs/heads/v2.0.0/v9.9.9` — a branch, not a tag, whose last segment is the
  // highest-looking version in the clone. `for-each-ref` prints its short name as
  // `v2.0.0/v9.9.9`, but a pattern anchored only at `v` matches its tail.
  runGit(dir, ["branch", "v2.0.0/v9.9.9"]);
  assert(
    runGit(dir, ["tag", "--list"]) === "v1.0.0" &&
      runGit(dir, ["for-each-ref", "--format=%(refname)", "refs/heads"]) ===
        "refs/heads/main\nrefs/heads/v2.0.0/v9.9.9",
    `the fixture holds one real tag and a branch whose last segment reads v9.9.9 (tags ${JSON.stringify(runGit(dir, ["tag", "--list"]))}, heads ${JSON.stringify(runGit(dir, ["for-each-ref", "--format=%(refname)", "refs/heads"]))})`,
  );
  const r = newestReleaseTag(dir);
  assert(
    r.status === 0 && r.out.startsWith("v1.0.0\t"),
    `a branch whose name ENDS in a release version is not a release (got ${JSON.stringify(r.out)})`,
  );

  // The mutant: drop the `refs/tags/` anchor (keep the `^`), and any ref whose
  // name IS a version is selected — here the branch `refs/tags/v9.9.9` that the
  // row's second half creates. The selector's own ref-namespace filter is what
  // makes the anchor redundant in production and load-bearing in the mutant.
  const body = mutateFn(
    "newest_release_tag",
    [
      [
        '  done < <(git for-each-ref --format=\'%(refname) %(objecttype) %(*objectname) %(objectname)\' refs/tags)',
        '  done < <(git for-each-ref --format=\'%(refname) %(objecttype) %(*objectname) %(objectname)\')',
      ],
      [
        'if [[ "$ref" =~ ^refs/tags/v([0-9]+)\\.([0-9]+)\\.([0-9]+)$ ]]; then\n      candidates+=("${ref#refs/tags/}")',
        'if [[ "$ref" =~ /v([0-9]+)\\.([0-9]+)\\.([0-9]+)$ ]]; then\n      candidates+=("${ref##*/}")',
      ],
    ],
    "unanchored-name",
  );
  // A ref whose full name is a version, in a namespace the selector must not
  // read: a tag written under a nested path so its refname is not `refs/tags/v…`.
  runGit(dir, ["update-ref", "refs/pi-rukas-fake/v9.9.9", runGit(dir, ["rev-parse", "main"])]);
  const m = selectWith(body, dir);
  assert(
    m.status === 0 && m.stdout.startsWith("v9.9.9\t"),
    `mutant: without the namespace filter a non-tag ref named like a release becomes the release (mutant answered ${JSON.stringify(m.stdout.trim())})`,
  );
  const real = newestReleaseTag(dir);
  assert(
    real.status === 0 && real.out.startsWith("v1.0.0\t"),
    `the real selector still answers the only real tag for the same fixture (got ${JSON.stringify(real.out)})`,
  );
}

process.exit(failed() === 0 ? 0 : 1);
