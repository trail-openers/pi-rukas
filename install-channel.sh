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
# any hand-added tag outside that grammar (for example `v9`, `v1.2`, `v1.2.3-rc1`)
# would win a `v*` prefix match or a plain version sort, and one of those would
# then be installed as "the release". A `-rc1` suffix after the patch is the
# pre-release form the same filter drops.
#
# The numeric compare is what makes the order right, and it is why the selection
# is done here rather than delegated: a plain `git for-each-ref
# --sort=-v:refname refs/tags/v9 refs/tags/v1.0.0` answers the bare `v9` first,
# and no sort flag can drop a name the pattern rejects (`v1.2.3-rc1`, `v1`,
# `v1.2`). The loop refuses a candidate whose name does not match the pattern
# before it compares anything.
#
# The commit is the tag's target, peeled through an annotated tag object. Both
# reads are batched — one `for-each-ref` for the whole tag namespace and one
# `cat-file --batch-check` for its objects — because the per-tag shape (one
# `rev-parse --verify` per candidate) costs one git process per release:
# measured 6.9 s against 0.4 s on a 3 000-tag fixture.
#
# Prints `tag<TAB>commit` on success; prints nothing and returns 1 when no tag
# in the clone is a release tag.
newest_release_tag() {
  local best="" best_major=-1 best_minor=-1 best_patch=-1
  local ref peeled target major minor patch
  local line oid type i
  local -a candidates=()
  local -a candidate_oids=()
  # The pattern is matched against the FULL refname, not the short name, and the
  # reason is a shape this suite once got silently wrong: a lightweight tag's
  # short name is ambiguous whenever any other ref ends in the same three
  # numbers — a branch `v2.0.0/v1.0.0` prints the short name `v1.0.0`, which the
  # version pattern cannot tell from the tag. `refs/tags/<grammar>` has exactly
  # one namespace, so `git for-each-ref … refs/tags` plus the anchored pattern
  # can only name tags.
  #
  # The peel column is what makes an annotated tag's target readable without a
  # second git call; it is empty for a lightweight tag, whose own object IS its
  # target. `IFS` is the default (whitespace), so an empty peel column
  # collapses into the following object name and the four names still line up.
  # The `|| [ -n "$ref" ]` keeps a final line that carries no trailing newline.
  while read -r ref _objecttype peeled target || [ -n "$ref" ]; do
    [ -n "$ref" ] || continue
    if [[ "$ref" =~ ^refs/tags/v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
      candidates+=("${ref#refs/tags/}")
      candidate_oids+=("${peeled:-$target}")
    fi
  done < <(git for-each-ref --format='%(refname) %(objecttype) %(*objectname) %(objectname)' refs/tags)
  [ "${#candidates[@]}" -gt 0 ] || return 1
  # One process for every candidate: `<oid> <type> <size>` per line, in the
  # order the oids were written to stdin (a tag object prints `<oid> tag`, a
  # missing one `<oid> missing`, with no size). The type is the MIDDLE field —
  # reading the last would read the byte size and refuse every candidate.
  #
  # The oid that goes in is the tag's TARGET: the peel column for an annotated
  # tag, the tag's own object for a lightweight one. A tag object that arrived
  # without the commit it points at has no peel, so its own object is checked,
  # comes back `tag`, and is refused rather than installed — the same verdict the
  # per-tag shape reached through `rev-parse --verify`.
  local -a checked=()
  while IFS= read -r line || [ -n "$line" ]; do
    checked+=("$line")
  done < <(printf '%s\n' "${candidate_oids[@]}" | git cat-file --batch-check)
  for i in "${!candidates[@]}"; do
    line="${checked[i]:-}"
    oid="${line%% *}"
    type="${line#"$oid" }"; type="${type%% *}"
    [ "$oid" = "${candidate_oids[i]}" ] || continue
    [ "$type" = "commit" ] || continue
    [[ "${candidates[i]}" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)$ ]] || continue
    major="${BASH_REMATCH[1]}"
    minor="${BASH_REMATCH[2]}"
    patch="${BASH_REMATCH[3]}"
    major=$((10#$major)); minor=$((10#$minor)); patch=$((10#$patch))
    if [[ "$major" -gt "$best_major" ]] ||
      { [[ "$major" -eq "$best_major" ]] && [[ "$minor" -gt "$best_minor" ]]; } ||
      { [[ "$major" -eq "$best_major" ]] && [[ "$minor" -eq "$best_minor" ]] &&
        [[ "$patch" -gt "$best_patch" ]]; }; then
      best="${candidates[i]}"
      target="$oid"
      best_major="$major"; best_minor="$minor"; best_patch="$patch"
    fi
  done
  [ -n "$best" ] || return 1
  printf '%s\t%s\n' "$best" "$target"
}

# What `git fetch` would contact for this clone, printed on one line.
#
# The name looked up is the literal `origin`, which is what `git clone` writes
# for the URL it cloned from — the same name the step's own refspecs fetch into
# (`refs/remotes/origin/…`), so the URL that is checked and the tree that is
# fetched cannot come from different remotes. A clone that names its upstream
# anything else (an added `upstream`, a fork's chosen name) is refused here
# rather than fetched from a remote nobody asked for.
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
# change, or an operation git is still in the middle of. Prints the offending
# paths, one per line, when it refuses, so the operator sees what to commit or
# stash without re-running the status by hand.
#
# Untracked and ignored files are NOT dirt and never refuse: they are the
# `dist/prompts/` and `extension/aot/` a previous install wrote (both
# gitignored), and refusing on them would block every re-run. They are equally
# not deleted — the move is a plain `git checkout --detach`, never `-f` and
# never a `reset --hard` — and a name git would have to overwrite on the move
# makes git itself refuse with its own message, which the caller prints
# verbatim rather than papering over.
#
# An in-progress merge, cherry-pick, revert or rebase is dirt even where the
# index looks clean: the operation's own state is what a checkout would drop,
# and a half-resolved conflict is not something to install over. `--git-path`
# resolves each path so the check follows a worktree's own gitdir rather than
# assuming the layout, and it is checked before anything else because the
# operation's state is the one condition that survives a clean-looking status.
#
# Returns 0 when the move is safe, 1 when it must not be attempted.
refuse_dirty_checkout() {
  local dirty state
  for state in MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply; do
    if [ -e "$(git rev-parse --git-path "$state" 2>/dev/null)" ]; then
      echo "  an operation is in progress ($state) — not moving the checkout" >&2
      return 1
    fi
  done
  # Tracked dirt only (`--untracked-files=no`): the previous install's build
  # output is untracked, and is neither dirt nor something to refuse on. An
  # unreadable status is a refusal, never a clean reading.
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
# The fetch is `--tags`, not a bare fetch: a shallow clone (a shape operators
# use) carries no tag objects at all, so without it the tag list is empty and
# the release channel would refuse a healthy clone. Its failure is the named
# cause rather than an empty list, so a broken remote is never read as "this
# project has no releases". The refspec writes tags into their own namespace
# rather than the remote-tracking one: `refs/tags/*` is where every git tag
# reader looks, and no branch the operator made can be shadowed by a tag that
# arrives under `refs/remotes/origin/tags/*`.
#
# The fetch is bounded and non-interactive: `GIT_TERMINAL_PROMPT=0` so a
# credential prompt fails instead of sitting there, `GIT_SSH_COMMAND` defaulted
# to BatchMode with a connect timeout so an ssh auth prompt does the same (an
# operator's own value is respected, never overwritten), and `timeout` around
# the whole call where the platform ships one — macOS may not, and there the two
# env vars remain the guard. An installer that hangs on a dead remote installs
# nothing and says nothing, which is worse than a refusal. A timeout is reported
# as the fetch failure it is: never as "no releases", and never a reason to fall
# through to the other channel.
#
# The branch is fetched by name as well as by refspec: `git fetch --tags <url>`
# with no refspec negotiates only the remote's HEAD, so a default branch whose
# tip sits behind HEAD (or a clone whose HEAD is detached at a tag) would leave
# the edge channel's `refs/remotes/origin/<branch>` missing even though the
# fetch itself succeeded.
#
# The dirty check runs BEFORE the fetch: it is purely local, so a checkout that
# is going to be refused never moves a ref, and an operator who runs the
# installer on a dirty tree leaves the clone exactly as `git clone` left it.
#
# Test seam (never set by install.sh): PI_RUKAS_INSTALL_REMOTE replaces the
# fetch source, so the offline rows point it at a local repository and no row
# touches the network.
install_checkout_channel() {
  local channel="${1-$INSTALL_CHANNEL_RELEASE}" remote_url branch target
  if ! git rev-parse --git-dir >/dev/null 2>&1; then
    echo "!! $channel refused: not a git repository, nothing to move." >&2
    echo "   Clone the repository and re-run, or use '$INSTALL_CHANNEL_EDGE' from a checkout that has an origin." >&2
    return 1
  fi
  if ! refuse_dirty_checkout; then
    echo "!! $channel refused: the checkout holds tracked changes or an unfinished operation." >&2
    echo "   Commit, stash or finish them and re-run; nothing was moved." >&2
    return 1
  fi
  if ! remote_url="$(channel_remote_url)"; then
    echo "!! $channel refused: this checkout has no 'origin' remote to fetch from." >&2
    echo "   Add the remote, or re-run with '$INSTALL_CHANNEL_EDGE'." >&2
    return 1
  fi
  branch="$(channel_remote_head_branch)"
  branch="${branch:-$INSTALL_EDGE_FALLBACK_BRANCH}"
  export GIT_TERMINAL_PROMPT=0
  [ -n "${GIT_SSH_COMMAND:-}" ] || export GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=30"
  local -a fetch_cmd=(git fetch --tags "${PI_RUKAS_INSTALL_REMOTE-$remote_url}" \
    "+refs/tags/*:refs/tags/*" "+refs/heads/$branch:refs/remotes/origin/$branch")
  if command -v timeout >/dev/null 2>&1; then
    fetch_cmd=(timeout 120 "${fetch_cmd[@]}")
  fi
  if ! "${fetch_cmd[@]}"; then
    echo "!! $channel refused: 'git fetch --tags' failed against $remote_url." >&2
    echo "   Check the remote and network, then re-run; nothing was moved." >&2
    if [ "$channel" = "$INSTALL_CHANNEL_RELEASE" ]; then
      echo "   To install from the branch tip instead, re-run with '$INSTALL_CHANNEL_EDGE'." >&2
    fi
    return 1
  fi

  if [ "$channel" = "$INSTALL_CHANNEL_EDGE" ]; then
    target="$(git rev-parse --verify --quiet "refs/remotes/origin/$branch")"
    if [ -z "$target" ]; then
      echo "!! $INSTALL_CHANNEL_EDGE refused: refs/remotes/origin/$branch does not name a commit." >&2
      echo "   Fetch the branch (git fetch origin $branch) and re-run; nothing was moved." >&2
      return 1
    fi
    # The move lands ON the local branch only when that branch already IS the
    # fetched tip, so a later `git pull` behaves as the troubleshooting recipes
    # still assume. `git fetch` with an explicit refspec does not update
    # refs/heads/<branch>, so a local branch sitting behind (or diverged from)
    # the tip is NOT the tip, and checking it out by name would report success
    # at the old commit. In every other case HEAD goes detached at the resolved
    # commit — the operator asked for the tip and this resolved it already, so
    # no user-side pull is needed either way.
    local local_branch
    local_branch="$(git rev-parse --verify --quiet "refs/heads/$branch")"
    if [ "$local_branch" = "$target" ]; then
      if ! git checkout "$branch"; then
        echo "!! $INSTALL_CHANNEL_EDGE refused: 'git checkout $branch' failed; nothing was moved." >&2
        return 1
      fi
    elif ! git checkout --detach "$target"; then
      echo "!! $INSTALL_CHANNEL_EDGE refused: 'git checkout --detach $target' failed; nothing was moved." >&2
      return 1
    fi
    # The only thing that makes this a success is HEAD naming the tip that was
    # just resolved; a move that landed elsewhere has installed nothing.
    if [ "$(git rev-parse HEAD)" != "$target" ]; then
      echo "!! $INSTALL_CHANNEL_EDGE refused: HEAD is not refs/remotes/origin/$branch after the move; nothing was installed from it." >&2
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
  # `release_tag`/`release_commit`, not `tag`/`commit`: `newest_release_tag`
  # declares `local tag` and `local target`, and bash reaches through the
  # CALLER's scope for those names — a name shared here would be written by the
  # callee and read after it returned, which is how a selector result can be
  # silently replaced. Nothing in this function reuses the callee's names.
  local release_tag release_commit
  release_tag="${target%%$'\t'*}"
  release_commit="${target#*$'\t'}"
  # `--detach` at the RESOLVED COMMIT, never the tag's bare name: a bare name is
  # resolved through refs/heads before refs/tags, so a local branch that carries
  # the tag's name at another commit gets checked out instead — and git exits 0
  # doing it. The object id the selector already holds cannot be shadowed. Never
  # a forced checkout or a hard reset either — those are how a re-run would
  # sweep the untracked build output the next steps rebuild.
  if ! git checkout --detach "$release_commit"; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: 'git checkout --detach $release_commit' failed; nothing was moved." >&2
    return 1
  fi
  if [ "$(git rev-parse HEAD)" != "$release_commit" ]; then
    echo "!! $INSTALL_CHANNEL_RELEASE refused: HEAD is not $release_tag after the move; nothing was installed from it." >&2
    return 1
  fi
  echo "==> Install channel: $INSTALL_CHANNEL_RELEASE — checked out $release_tag ($(git rev-parse --short HEAD))"
  return 0
}
