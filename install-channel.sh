#!/usr/bin/env bash
# pi-rukas install channel — source-able helpers for install.sh.
#
# Sourced by install.sh (not executed), like install-preflight.sh: install.sh
# sits against the 500-line hard limit (test-file-size-limit.ts), and a
# function on its own is testable in isolation — test-install-channel.ts
# extracts these functions by regex and drives them in a fresh `bash -c`
# against fixture repositories, so install.sh itself is never sourced and no
# install side effect runs. This file performs no side effects on source — it
# only defines functions and the channel constants.
#
# WHY A CHANNEL AT ALL: an installer that leaves the checkout on `main` hands
# every operator whatever was merged last hour. The default here is the newest
# published release tag, so a fresh clone gets the last thing that was cut as a
# release; `--edge` keeps the old behaviour (the mainline at its tip) for the
# operator who wants today's merges.

set -o allexport
# The channel names, single-sourced: install.sh's usage block, its printouts
# and this file's decisions all read these, so a rename cannot leave the usage
# text naming a channel the parser no longer accepts.
INSTALL_CHANNEL_RELEASE="release"
INSTALL_CHANNEL_EDGE="edge"
# How the edge channel names the branch when the clone carries no
# refs/remotes/origin/HEAD to read — the fallback, not the answer.
INSTALL_EDGE_FALLBACK_BRANCH="main"
set +o allexport

# The newest release tag reachable in this clone, printed as `tag<TAB>commit`.
#
# A release tag is a tag named `v<MAJOR>.<MINOR>.<PATCH>` with three numeric
# components, the grammar release-please publishes (`include-v-in-tag: true`,
# `release-type: node`). The numeric filter is the point and not decoration:
# a real clone carries hand-added tags outside release-please (this checkout
# has a bare `v9`, plus shapes like `v1` and `v1.2`), and a `v*` prefix match
# would install one of those. A `-rc1` suffix after the patch is the pre-release
# form the same filter drops.
#
# Ordering is numeric component-by-component because the selection and the
# filter are one step: `--sort=-v:refname` or `sort -V` orders the names it is
# given, so it still returns the stray `v9` first — `git for-each-ref
# --sort=-v:refname refs/tags/v9 refs/tags/v1.0.0` answers `v9` — and neither
# flag can drop a name the pattern rejects (`v1.2.3-rc1`, `v1`, `v1.2`). The
# loop refuses a candidate whose name does not match the pattern before it
# compares anything, so a dangling tag object cannot become the answer either.
#
# The commit is the tag's target, resolved through annotated tags — which is
# why the list is walked in candidate order and the first resolvable candidate
# wins, rather than the whole set being pushed through one `xrefs`: an
# annotated tag object that was never fetched resolves to nothing, and
# `rev-parse --verify` reports it, so a dangling tag cannot silently become the
# install target.
#
# Prints `tag<TAB>commit` on success; prints nothing and returns 1 when no tag
# in the clone is a release tag.
newest_release_tag() {
  local best="" best_major=-1 best_minor=-1 best_patch=-1 tag target major minor patch
  while IFS= read -r tag; do
    [ -n "$tag" ] || continue
    if [[ "$tag" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
      major="${BASH_REMATCH[1]}"
      minor="${BASH_REMATCH[2]}"
      patch="${BASH_REMATCH[3]}"
      major=$((10#$major)); minor=$((10#$minor)); patch=$((10#$patch))
      target="$(git rev-parse --verify --quiet "${tag}^{commit}")" || continue
      [ -n "$target" ] || continue
      if [[ "$major" -gt "$best_major" ]] ||
        { [[ "$major" -eq "$best_major" ]] && [[ "$minor" -gt "$best_minor" ]]; } ||
        { [[ "$major" -eq "$best_major" ]] && [[ "$minor" -eq "$best_minor" ]] &&
          [[ "$patch" -gt "$best_patch" ]]; }; then
        best="$tag"
        best_major="$major"; best_minor="$minor"; best_patch="$patch"
      fi
    fi
  done < <(git tag --list)
  if [ -z "$best" ]; then
    return 1
  fi
  target="$(git rev-parse --verify --quiet "${best}^{commit}")"
  printf '%s\t%s\n' "$best" "$target"
}

# What `git fetch` would contact for this clone, printed on one line.
#
# `git remote get-url` is a read of an already-configured remote, not a write:
# no `git remote add`, no `git config`, so the shared .git/config is untouched.
# The remote's configured name is used, not a literal `origin`: a fork names
# its upstream whatever its author chose, and the installer must follow the
# clone, not a guess.
#
# Prints nothing and returns 1 when there is no `origin` remote — a tree the
# operator built by hand, or a vendor copy with no remote at all.
channel_remote_url() {
  local remote="origin" url
  url="$(git remote get-url "$remote" 2>/dev/null)" || return 1
  [ -n "$url" ] || return 1
  printf '%s\n' "$url"
}

# Read the default branch recorded in the clone's own refs.
#
# `git symbolic-ref` reads the local ref that `git clone` writes and `git
# remote set-head origin -a` refreshes, so resolving the edge channel costs no
# network — no `gh`, and no forge adapter that would authenticate against
# whichever token the host happens to hold. A clone that never got the ref
# (fetched without it, or a remote whose HEAD was unset) answers nothing, and
# the caller decides whether that is a stop or the `main` fallback.
#
# Prints the branch name (with `refs/remotes/origin/` and `origin/` stripped);
# prints nothing and returns 1 when the ref is missing or empty.
channel_remote_head_branch() {
  local ref
  ref="$(git symbolic-ref --quiet refs/remotes/origin/HEAD 2>/dev/null)" || return 1
  [ -n "$ref" ] || return 1
  ref="${ref#refs/remotes/}"
  ref="${ref#origin/}"
  [ -n "$ref" ] || return 1
  printf '%s\n' "$ref"
}

# Refuse to move a checkout that holds work: a tracked modification, a staged
# change, or a conflict. Prints the offending paths, one per line, when it
# refuses, so the operator sees what to commit or stash without re-running the
# status by hand.
#
# Untracked and ignored files are NOT dirt and never refuse: they are the
# `dist/prompts/` and `extension/aot/` a previous install wrote (both
# gitignored), and refusing on them would block every re-run. They are equally
# not deleted — the move is a plain `git checkout --detach`, never `-f` and
# never a `reset --hard` — and a name git would have to overwrite on the move
# makes git itself refuse with its own message, which the caller prints
# verbatim rather than papering over.
#
# Returns 0 when the move is safe, 1 when it must not be attempted.
refuse_dirty_checkout() {
  local dirty
  # Both spellings of the same idea: `-uno` is the documented short form, and
  # an older git that does not know it answers with a fatal rather than a
  # verdict. An unreadable status is a refusal, never a clean reading.
  if ! dirty="$(git status --porcelain=v1 --untracked-files=no 2>/dev/null)"; then
    echo "  could not read git status — not moving the checkout" >&2
    return 1
  fi
  if [ -n "$dirty" ]; then
    echo "  tracked changes would be left behind:" >&2
    while IFS= read -r line; do
      [ -n "$line" ] || continue
      echo "    ${line:3}" >&2
    done <<<"$dirty"
    return 1
  fi
  return 0
}

# Move the checkout in ENSEMBLE_DIR to the channel's target.
#
# Prints its decisions on stdout (install.sh's own `==>` voice) and every
# refusal on stderr. Returns 0 only when HEAD now names the target; any other
# return means nothing was moved, which is what lets install.sh stop before its
# first side effect instead of building prompts out of the wrong commit.
#
# The fetch is `--tags`, not a bare fetch: `git clone --depth 1` — the shape
# the README tells people to run — carries no tag objects at all, so without it
# the tag list is empty and the release channel would refuse a healthy clone.
# Its failure is the named cause rather than an empty list, so a broken remote
# is never read as "this project has no releases". The refspec writes tags into
# their own namespace rather than the remote-tracking one: `refs/tags/*` is
# where every git tag reader looks, and no branch the operator made can be
# shadowed by a tag that arrives under `refs/remotes/origin/tags/*`.
#
# The branch is fetched by name as well as by refspec: `git fetch --tags <url>`
# with no refspec negotiates only the remote's HEAD, so a default branch whose
# tip sits behind HEAD (or a clone whose HEAD is detached at a tag) would leave
# the edge channel's `refs/remotes/origin/<branch>` missing even though the
# fetch itself succeeded.
#
# Test seam (never set by install.sh): PI_RUKAS_INSTALL_REMOTE replaces the
# fetch source, so the offline rows point it at a local repository and no row
# touches the network.
install_checkout_channel() {
  local channel="$1" remote_url branch target
  if ! git rev-parse --git-dir >/dev/null 2>&1; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: not a git repository, nothing to move." >&2
    echo "   Clone the repository and re-run, or use '$INSTALL_CHANNEL_EDGE' from a checkout that has an origin." >&2
    return 1
  fi
  if ! remote_url="$(channel_remote_url)"; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: this checkout has no 'origin' remote to fetch from." >&2
    echo "   Add the remote, or re-run with '$INSTALL_CHANNEL_EDGE'." >&2
    return 1
  fi
  branch="$(channel_remote_head_branch)"
  branch="${branch:-$INSTALL_EDGE_FALLBACK_BRANCH}"
  if ! git fetch --tags "${PI_RUKAS_INSTALL_REMOTE-$remote_url}" \
      "+refs/tags/*:refs/tags/*" "+refs/heads/$branch:refs/remotes/origin/$branch"; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: 'git fetch --tags' failed against $remote_url." >&2
    echo "   Check the remote and network, then re-run; nothing was moved." >&2
    echo "   To install from the branch tip instead, re-run with '$INSTALL_CHANNEL_EDGE'." >&2
    return 1
  fi

  if [ "$channel" = "$INSTALL_CHANNEL_EDGE" ]; then
    target="$(git rev-parse --verify --quiet "refs/remotes/origin/$branch")"
    if [ -z "$target" ]; then
      echo "!! $INSTALL_CHANNEL_EDGE refused: refs/remotes/origin/$branch does not name a commit." >&2
      echo "   Fetch the branch (git fetch origin $branch) and re-run; nothing was moved." >&2
      return 1
    fi
    if ! refuse_dirty_checkout; then
      echo "!! $INSTALL_CHANNEL_EDGE refused: the checkout holds tracked changes." >&2
      echo "   Commit or stash them and re-run; nothing was moved." >&2
      return 1
    fi
    # A normal clone carries this branch, so the move lands ON it and a later
    # `git pull` behaves as the troubleshooting recipes still assume. A shallow
    # clone does not, so HEAD goes detached to the fetched tip — the operator
    # asked for the tip, and the installer resolved it already, so no
    # user-side pull is needed either way.
    if git rev-parse --verify --quiet HEAD >/dev/null 2>&1 \
      && [ -n "$(git rev-parse --abbrev-ref --symbolic-full-name "$branch" 2>/dev/null)" ]; then
      if ! git checkout "$branch"; then
        echo "!! $INSTALL_CHANNEL_EDGE refused: 'git checkout $branch' failed; nothing was moved." >&2
        return 1
      fi
    elif ! git checkout --detach "$target"; then
      echo "!! $INSTALL_CHANNEL_EDGE refused: 'git checkout --detach $target' failed; nothing was moved." >&2
      return 1
    fi
    echo "==> Install channel: $INSTALL_CHANNEL_EDGE — $branch at $(git rev-parse --short HEAD)"
    return 0
  fi

  if ! target="$(newest_release_tag)"; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: no release tag (v<MAJOR>.<MINOR>.<PATCH>) is reachable from $remote_url." >&2
    echo "   Either the project publishes none or the fetch brought none back — the installer will not guess." >&2
    echo "   Re-run with '$INSTALL_CHANNEL_EDGE' to install the branch tip instead; nothing was moved." >&2
    return 1
  fi
  local tag commit
  tag="${target%%$'\t'*}"
  commit="${target#*$'\t'}"
  if ! refuse_dirty_checkout; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: the checkout holds tracked changes." >&2
    echo "   Commit or stash them and re-run; nothing was moved." >&2
    return 1
  fi
  # `--detach` so the move never disturbs a branch the operator may have
  # committed onto, and never a forced checkout or a hard reset — those are how
  # a re-run would sweep the untracked build output the next steps rebuild.
  if ! git checkout --detach "$tag"; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: 'git checkout --detach $tag' failed; nothing was moved." >&2
    return 1
  fi
  if [ "$(git rev-parse HEAD)" != "$commit" ]; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: HEAD is not $tag after the move; nothing was installed from it." >&2
    return 1
  fi
  echo "==> Install channel: $INSTALL_CHANNEL_RELEASE — checked out $tag ($(git rev-parse --short HEAD))"
  return 0
}
