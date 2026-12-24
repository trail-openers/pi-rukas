#!/usr/bin/env bash
set -euo pipefail

# pi-rukas installer — idempotent.
#
# 1. Builds the per-role system prompts from manifests/ + modules/ + agents-base/.
# 2. Symlinks skill/ into ~/.pi/agent/skills/ (Claude-Agent-Skills compatible).
# 3. Installs extension deps and registers the extension with Pi.
# 4. Pulls (or builds, opt-in) the sandbox Docker image.
#
# The installer moves this checkout onto a channel BEFORE it builds, links,
# writes any config or pulls an image, so a checkout left on a stale commit
# cannot produce a half-installed host: the channel step is the first thing that
# can fail, and it fails while the install has still written nothing.
#   release (default)  fetch tags, check out the newest v<MAJOR>.<MINOR>.<PATCH>
#                      release tag. Updating is re-running this script.
#   --edge             check out the tip of the remote's default branch — the
#                      behaviour this installer had before channels existed.
#   --in-place         no channel: install the tree exactly as it stands.
# Flags:
#   --edge          Install the edge channel (the mainline tip) instead of the
#                   newest release tag.
#   --in-place      Install this tree as it stands: no git fetch, no checkout,
#                   no .git needed (source tarball, image build). Cannot be
#                   combined with --edge.
#   --build         Force a local image build instead of pulling from GHCR.
#                   Use when you're iterating on the Dockerfile.
#   --pull-only     Hard-fail if the registry pull doesn't work — no fallback build.
#   --help, -h      Print this text.
#
# The line below is the --help scraper's stop line, so every flag the usage
# text has to name is documented above it.
IMAGE_MODE="auto"  # auto | force-build | force-pull
INSTALL_CHANNEL="release"  # release | edge — the channel names live in install-channel.sh
IN_PLACE=0
for arg in "$@"; do
  case "$arg" in
    --edge) INSTALL_CHANNEL="edge" ;;
    --in-place) IN_PLACE=1 ;;
    --build) IMAGE_MODE="force-build" ;;
    --pull-only) IMAGE_MODE="force-pull" ;;
    --help|-h)
      sed -n '1,/^IMAGE_MODE=/p' "$0" | grep -E '^# ?' | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "!! Unknown flag: $arg" >&2
      sed -n '1,/^IMAGE_MODE=/p' "$0" | grep -E '^# ?' | sed 's/^# \{0,1\}//' >&2
      exit 1
      ;;
  esac
done
if [ "$IN_PLACE" = 1 ] && [ "$INSTALL_CHANNEL" = "edge" ]; then
  echo "!! --edge and --in-place contradict each other: one moves the checkout, the other leaves it alone." >&2
  exit 1
fi

ENSEMBLE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PI_AGENT_DIR="${PI_AGENT_DIR:-$HOME/.pi/agent}"
EXT_DIR="$PI_AGENT_DIR/extensions"
# ---- Platform guard (#491) ----------------------------------------------------
#
# Supported: macOS and Linux (WSL2 expected to work, untested).
# Refused: everything else — Git Bash / MSYS2 / Cygwin on native Windows,
# BSDs, etc. Deliberately NEGATIVE (refuse when uname -s is neither Linux
# nor Darwin) rather than a positive match on MSYS*/MINGW*/CYGWIN*:
# a bash script can only run on Windows under those environments, so a
# positive matchlist catches the closest-to-working and misses every
# genuinely broken one. On Linux and macOS uname -s is exactly "Linux"
# or "Darwin", so an exact match on those two values is safe.
#
# Native PowerShell and cmd never reach this script at all — the shebang
# excludes them — and are addressed by the README's platform statement alone;
# this guard covers the shells that DO execute it but cannot complete.
# classify_os is a small named function taking the uname value so the
# classification is testable in isolation (smoke test: test-os-guard.ts).
classify_os() {
  case "$1" in
    Darwin) echo "supported" ;;
    Linux)  echo "supported" ;;
    *)      echo "unsupported" ;;
  esac
}

UNAME_S="$(uname -s)"
if [ "$(classify_os "$UNAME_S")" = "unsupported" ]; then
  echo "!! This system's uname is '$UNAME_S'. pi-rukas supports macOS and" >&2
  echo "   Linux only: every entrypoint is a bash script, installation relies on" >&2
  echo "   symlinks, and the sandbox mounts the project at the host's absolute" >&2
  echo "   path — none of which work on native Windows." >&2
  echo "   On Windows, use WSL2 (expected to work, untested); it needs Docker" >&2
  echo "   (Docker Desktop with WSL2 integration, or an equivalent daemon) for" >&2
  echo "   sandbox mode. See docs/troubleshooting.md → Platform support." >&2
  exit 1
fi

echo "==> pi-rukas install"
echo "    ensemble dir: $ENSEMBLE_DIR"
echo "    pi agent dir: $PI_AGENT_DIR"

# ---- 0a. Move the checkout onto its install channel ---------------------------

# Everything above this line only prints and checks; nothing below it has
# written to disk yet (see the marker at the skills link). The channel step
# therefore sits here: when tag resolution fails, or the tree is dirty, the
# installer stops with the host untouched and the checkout still on the commit
# it was on, rather than installing a half-built prompt set out of the wrong
# commit. The helper is sourced, not inlined, so test-install-channel.ts can
# drive it against fixture repositories the way test-pi-min-version.ts drives
# the preflight helper.
source "$ENSEMBLE_DIR/install-channel.sh"

[ "$IN_PLACE" = 1 ] || install_checkout_channel "$INSTALL_CHANNEL" || {
  echo "!! Install stopped before any change was made — resolve the cause above and re-run."
  exit 1  # still before the first write
}

# ---- 0. Preflight: required CLIs ---------------------------------------------

# Pi has a version floor (single source: install-preflight.sh, #578) — the
# other required CLIs are presence-only. The helpers are sourced, not
# inlined, so test-pi-min-version.ts can drive the version logic against
# faked `pi --version` output the same way test-os-guard.ts drives
# classify_os.
source "$ENSEMBLE_DIR/install-preflight.sh"

missing=()
check_cmd() {
  local cmd="$1"
  local hint="$2"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    missing+=("$cmd — $hint")
  fi
}

# pi is special-cased: presence is not enough, the installed version must
# meet the floor (install-preflight.sh, #578) — reported separately.
# Hard dependencies — install continues but tools will fail at runtime.
# Single source for the preflight set ("name:hint" entries); the
# prerequisite-drift gate (test-prerequisite-drift.ts) parses this array
# and cross-checks it against the README + .devcontainer/Dockerfile.
REQUIRED_CLIS=(
  "pi:bun add -g @earendil-works/pi-coding-agent@${MIN_PI_VERSION}"
  "git:OS package manager"
  "forge:brew install gh (GitHub) or brew install --no-quarantine glab (GitLab) — checked below"
  "jq:brew install jq"
  "vipune:cargo install vipune  (https://github.com/randomm/vipune)"
  "oo:cargo install double-o --version ${MIN_OO_VERSION}  (https://github.com/randomm/oo)"
  "parallel-cli:npm install -g parallel-web-cli   (or: brew install parallel-web/tap/parallel-cli — then: parallel-cli login)"
  "ctx7:npm install -g ctx7  (free tier works without login; Node.js >= 18)"
)

PI_STATUS="$(pi_preflight_status)"
case "$PI_STATUS" in
  old:*)
    echo "!! ${PI_STATUS#old:}"
    echo "   pi-rukas needs pi ${MIN_PI_VERSION}+ — upgrade pi FIRST (subagents fail to"
    echo "   start on old pi). Upgrade with: ${PI_UPGRADE_CMD}"
    ;;
  unparseable:*)
    echo "!! pi --version returned unparsable output: '${PI_STATUS#unparseable:}'"
    echo "   pi-rukas cannot verify the minimum version (${MIN_PI_VERSION}) — refusing to assume latest; re-run ./install.sh after fixing the pi install."
    ;;
esac

OO_STATUS="$(oo_preflight_status)"
case "$OO_STATUS" in
  old:*)
    echo "!! ${OO_STATUS#old:}"
    echo "   Upgrade with: cargo install double-o --version ${MIN_OO_VERSION}"
    ;;
  unparseable:*)
    echo "!! oo version returned unparsable output: '${OO_STATUS#unparseable:}'"
    echo "   pi-rukas cannot verify the minimum version (${MIN_OO_VERSION}) — refusing to assume latest; re-run ./install.sh after fixing the oo install."
    ;;
esac

for entry in "${REQUIRED_CLIS[@]}"; do
  case "${entry%%:*}" in
    forge) # pseudo-name: skip — the dedicated gh-OR-glab check below is the
      # single source of the operator-visible forge warning (#967); probing
      # here would make the warning print twice.
      ;;
    *) check_cmd "${entry%%:*}" "${entry#*:}" ;;
  esac
done

# Forge CLI — dual-forge support (#608): require gh OR glab. The "forge"
# entry in REQUIRED_CLIS is a pseudo-name; this is the real check —
# warn-not-fail, by the same token as the missing[] block below.
if ! command -v gh >/dev/null 2>&1 && ! command -v glab >/dev/null 2>&1; then
  echo "!! Neither gh nor glab found — forge operations (issues, PRs, CI) will fail at runtime."
  echo "   Install one: brew install gh (GitHub) or brew install --no-quarantine glab (GitLab)"
fi

# codebase-memory-mcp is not preflighted here — it's an MCP server loaded by
# Pi 1.0.0's native MCP (mcp.json), not a CLI on PATH. See README → Using MCP
# servers + https://github.com/DeusData/codebase-memory-mcp

if [ ${#missing[@]} -gt 0 ]; then
  echo ""
  echo "!! Missing dependencies (see README → Prerequisites):"
  for m in "${missing[@]}"; do echo "   - $m"; done
  echo ""
  echo "   Install continues, but agents will fail at runtime without these."
  echo ""
fi

# ---- 1. Build role prompts ----------------------------------------------------

echo "==> Building role prompts"
cd "$ENSEMBLE_DIR"
PI_ENSEMBLE_BASE="$ENSEMBLE_DIR" PROMPTS_DIR="$ENSEMBLE_DIR/dist/prompts" \
  ./build.sh standard

# ---- 2. Remove any old pi-prompts symlinks -----------------------------------

# Older installer revisions symlinked pi-prompts/ into ~/.pi/agent/prompts/,
# which made Pi auto-discover them as file-based templates AND our extension
# also register the same slash-command names — a collision that showed the
# user two entries in autocomplete. Clean up any stale symlinks.
if [ -d "$PI_AGENT_DIR/prompts" ]; then
  for name in start.md research.md plan.md work.md review.md; do
    target="$PI_AGENT_DIR/prompts/$name"
    if [ -L "$target" ]; then
      link_dest="$(readlink "$target")"
      case "$link_dest" in
        *pi-rukas/pi-prompts/*)
          echo "==> Removing stale prompt symlink: $target"
          rm -f "$target"
          ;;
      esac
    fi
  done
fi

# ---- 3. Symlink skills --------------------------------------------------------

# first side effect: everything before this line only prints and checks
mkdir -p "$PI_AGENT_DIR/skills"
echo "==> Symlinking skills → $PI_AGENT_DIR/skills/"
for d in "$ENSEMBLE_DIR/skill"/*; do
  [ -d "$d" ] || continue
  name="$(basename "$d")"
  target="$PI_AGENT_DIR/skills/$name"
  ln -sfn "$d" "$target"
done
echo "    $(ls -1 "$PI_AGENT_DIR/skills" | wc -l | tr -d ' ') skills linked"

# ---- 4. Build extension -------------------------------------------------------

if command -v bun >/dev/null 2>&1; then
  echo "==> Installing extension deps (bun)"
  (cd "$ENSEMBLE_DIR/extension" && bun install)
  # The bundles PI_ENSEMBLE_CHILD_EXTENSION_LOAD=aot loads; unused in the default mode.
  (cd "$ENSEMBLE_DIR/extension" && bun run build:aot >/dev/null) ||
    echo "!! build:aot failed — children load the extension from source"
elif command -v npm >/dev/null 2>&1; then
  echo "==> Installing extension deps (npm)"
  rm -rf "$ENSEMBLE_DIR/extension/aot"
  (cd "$ENSEMBLE_DIR/extension" && npm install)
else
  echo "!! No bun or npm found — skipping extension install. Install one and re-run."
fi

# ---- 5. Register the extension with Pi ---------------------------------------

# Pi scans the agent dir for extensions whatever `--extension` says, so this
# registration — not the caller's arguments — decides what a discovering
# session recompiles with a fresh TMPDIR (~15 s for the TypeScript): a bare
# `pi -p` or an interactive pi. Ensemble children spawn with --no-extensions
# and never load this copy. Register the bundles `bun run build:aot` built
# moments above when the build completed; `aot/.built` is stamped last, so
# its absence means no complete build and the TypeScript keeps today's
# behaviour. `PI_ENSEMBLE_REGISTER=source` keeps the TypeScript registration
# even when the bundles exist, for a developer working in the checkout.
# Named function so the smoke test drives it without running the installer
# (like classify_os).
pick_ext_registration() {
  # `-` not `:-`: an explicitly empty value is a mistake worth a warning,
  # not a silent route to the bundle default.
  case "${PI_ENSEMBLE_REGISTER-bundle}" in
    bundle)
      if [ -f "$ENSEMBLE_DIR/extension/aot/.built" ]; then
        echo "$ENSEMBLE_DIR/extension/aot"
        return
      fi
      ;;
    source) ;;
    *) echo "!! Unrecognized PI_ENSEMBLE_REGISTER='$PI_ENSEMBLE_REGISTER' — registering the TypeScript folder" >&2 ;;
  esac
  echo "$ENSEMBLE_DIR/extension"
}

mkdir -p "$EXT_DIR"
ext_target="$EXT_DIR/pi-rukas"
ext_registration="$(pick_ext_registration)"
ln -sfn "$ext_registration" "$ext_target"
echo "==> Registered extension at $ext_target → $ext_registration"

pi_mcp_remove "$PI_AGENT_DIR"

# ---- 6. Register codebase-memory-mcp with Pi 1.0.0 native MCP -----------------
#
# codebase-memory-mcp ships its own install script that writes MCP configs
# for Claude Code / Codex / OpenCode — but NOT for Pi 1.0.0's native MCP.
# Native MCP reads ~/.pi/agent/mcp.json (user-level) and .pi/mcp.json
# (project-level, after trust). We wire the entry into the user-global config
# — idempotent, merge-safe, key-level replace of .mcpServers.codebase_memory.
# The server key is `codebase_memory` (underscore) so Pi's native naming
# produces doctrine-matching tool names (mcp__codebase_memory__<tool>); the
# seven read-side tools go through `exposure: "direct"` and
# `autoEnableCodemode: false` stops the codemode built-in from auto-activating
# (see docs/mcp.md). PATH-portability: we write the BINARY NAME (not the
# absolute path) so the same mcp.json works in host AND sandbox contexts
# (PR #200 shipped absolute paths; the sandbox couldn't spawn the host path).
CBM_BIN=""
if command -v codebase-memory-mcp >/dev/null 2>&1; then
  CBM_BIN="codebase-memory-mcp"   # PATH-relative name (see comment above)
elif [ -x "$HOME/.local/bin/codebase-memory-mcp" ]; then
  CBM_BIN="codebase-memory-mcp"
  # Detected at $HOME/.local/bin but not currently on $PATH. install.sh
  # already warns about ~/.local/bin not being on PATH if applicable
  # (see sandbox-setup block). If PATH is fixed, the binary name resolves.
fi

if [ -n "$CBM_BIN" ]; then
  echo "==> Registering codebase-memory-mcp with Pi 1.0.0 native MCP"
  echo "    binary: $CBM_BIN (PATH-resolved at MCP-spawn time; portable across host + sandbox)"
  MCP_CONFIG="$PI_AGENT_DIR/mcp.json"
  mkdir -p "$PI_AGENT_DIR"

  if [ ! -f "$MCP_CONFIG" ]; then
    echo '{"mcpServers": {}}' > "$MCP_CONFIG"
  fi

  # Validate JSON before merge — refuse to clobber a malformed file.
  if ! jq empty "$MCP_CONFIG" >/dev/null 2>&1; then
    echo "!! $MCP_CONFIG is not valid JSON — skipping codebase-memory-mcp registration."
    echo "   Fix the file and re-run install.sh, or add the server manually:"
    echo "     mcpServers.codebase_memory = {command: $CBM_BIN, args: [], exposure: \"direct\"}"
  else
    # Merge our entry; preserve everything else. Key-level replace of
    # .mcpServers.codebase_memory on re-runs so updates to args/exposure
    # propagate without leaving stale fields. Set autoEnableCodemode: false
    # at the top level (idempotent — re-setting is a no-op if already set).
    # Tmp lives in $PI_AGENT_DIR (never world-readable /tmp) and is guarded
    # like the legacy migration: on jq failure the tmp is removed and
    # $MCP_CONFIG is left untouched, which also blocks the legacy removal
    # below (it re-checks the native key first).
    tmp="$(mktemp "$PI_AGENT_DIR/.mcp.json.XXXXXX")" || { echo "!! mktemp failed — $MCP_CONFIG untouched"; exit 1; }
    if ! jq --arg cmd "$CBM_BIN" '.mcpServers //= {} | .mcpServers.codebase_memory = {command: $cmd, args: [], exposure: "direct"} | .autoEnableCodemode = false' "$MCP_CONFIG" > "$tmp"; then
      rm -f "$tmp"
      echo "!! native MCP write failed — $MCP_CONFIG untouched"
    else
      mv "$tmp" "$MCP_CONFIG" && chmod 600 "$MCP_CONFIG"
      echo "    wrote $MCP_CONFIG (server key: codebase_memory; exposure: direct; autoEnableCodemode: false)"
    fi
  fi

  # Migration: remove the codebase_memory key from the legacy
  # ~/.config/mcp/mcp.json if present (the adapter-era config). The adapter
  # is gone, so this key is a dead second source; other keys are preserved.
  # ONLY after the native merge succeeded: if the native write was skipped
  # (malformed mcp.json) or failed, deleting the legacy key would leave
  # neither config working — the legacy entry stays as the fallback.
  # warn-only: a failed migration (return 1) must not abort the install
  # under set -e — the legacy file is left untouched on every failure path
  # anyway, so re-running install.sh can pick it up again.
  legacy_mcp_migrate "$MCP_CONFIG" "$HOME/.config/mcp/mcp.json" || true
else
  cat <<'CBM_HINT'
==> codebase-memory-mcp binary not found on \$PATH or at ~/.local/bin/.
    pi-rukas's code-search doctrine assumes this tool is available.
    Install per upstream — typical one-liner:
      curl -fsSL https://raw.githubusercontent.com/DeusData/codebase-memory-mcp/main/install.sh | bash
    After installing, re-run ./install.sh from pi-rukas to wire it into
    Pi 1.0.0's native MCP (user-global config at ~/.pi/agent/mcp.json).
CBM_HINT
fi

# ---- 6b. Pi provider retry defaults (PR #236, #295, #313, #1347) ------------
#
# Writes `retry.provider` (timeoutMs, maxRetries, maxRetryDelayMs) and the
# top-level `httpIdleTimeoutMs` into Pi's settings.json without clobbering an
# operator's own values. The values and their reasoning live with the helper.
source "$ENSEMBLE_DIR/install-retry-defaults.sh"
apply_provider_retry_defaults "$PI_AGENT_DIR/settings.json"

# ---- 7. Sandbox-mode setup (PR #197) ----------------------------------------
#
# `pi-rukas` (the wrapper) launches a Docker-sandboxed runtime where ALL
# per-call permission gating is disabled (PI_ENSEMBLE_SANDBOX_MODE=1). The
# container fence IS the trust boundary — host filesystem is protected by
# container isolation; host state we want to preserve (vipune memory,
# transcripts, model picks, MCP config, gh auth) is bind-mounted in.
#
# This block is OPTIONAL — if Docker isn't installed, host-mode `pi` still
# works with the legacy permission system. The user picks which to invoke.

PI_ENSEMBLE_IMAGE="${PI_ENSEMBLE_IMAGE:-ghcr.io/trail-openers/pi-rukas:latest}"

# Image acquisition: prefer `docker pull` (GHCR publishes on every merge to
# main via .github/workflows/publish-image.yml), fall back to local build
# only if pull fails or --build was passed. On broadband the pull is
# ~10–20s; a cold build is 10–30 min depending on host CPU.
acquire_image() {
  if [ "$IMAGE_MODE" = "force-build" ]; then
    echo "==> --build set; building locally: $PI_ENSEMBLE_IMAGE"
    docker build -t "$PI_ENSEMBLE_IMAGE" -f "$ENSEMBLE_DIR/.devcontainer/Dockerfile" "$ENSEMBLE_DIR"
    return $?
  fi
  echo "==> Pulling sandbox image: $PI_ENSEMBLE_IMAGE"
  if docker pull "$PI_ENSEMBLE_IMAGE"; then
    echo "    image pulled: $PI_ENSEMBLE_IMAGE"
    return 0
  fi
  if [ "$IMAGE_MODE" = "force-pull" ]; then
    echo "!! --pull-only set and pull failed. Aborting." >&2
    return 1
  fi
  echo "==> Pull failed; building locally from this checkout instead."
  echo "    (cold build ~10-30 min; Docker layer cache makes subsequent builds fast)"
  docker build -t "$PI_ENSEMBLE_IMAGE" -f "$ENSEMBLE_DIR/.devcontainer/Dockerfile" "$ENSEMBLE_DIR"
}

if command -v docker >/dev/null 2>&1; then
  if docker info >/dev/null 2>&1; then
    if acquire_image; then
      :
    else
      echo "!! Image acquisition failed — sandbox mode unavailable until you fix it."
      echo "   Re-run \`./install.sh\` after fixing. Host-mode \`pi\` still works."
    fi

    # Symlink bin/pi-rukas into ~/.local/bin/ (creating if missing).
    local_bin="$HOME/.local/bin"
    mkdir -p "$local_bin"
    ln -sfn "$ENSEMBLE_DIR/bin/pi-rukas" "$local_bin/pi-rukas"
    echo "==> Symlinked: $local_bin/pi-rukas -> $ENSEMBLE_DIR/bin/pi-rukas"

    case ":$PATH:" in
      *":$local_bin:"*) ;;
      *)
        echo "!! WARNING: $local_bin is NOT on your \$PATH."
        echo "   Add this to your shell rc:"
        echo "     export PATH=\"\$HOME/.local/bin:\$PATH\""
        ;;
    esac
  else
    echo "==> Docker installed but daemon not running — skipping sandbox image build."
    echo "    Start Docker and re-run \`./install.sh\` to build the image."
  fi
else
  echo "==> Docker not found — skipping sandbox mode setup."
  echo "    To enable the sandboxed \`pi-rukas\` runtime later, install Docker"
  echo "    (Docker Desktop / Colima / OrbStack), then re-run \`./install.sh\`."
  echo "    Host-mode \`pi\` (with the legacy permission system) works regardless."
fi

# The privacy guard's private denylist is the one piece of configuration that is
# never created for you: the file lives outside every repository precisely so no
# cycle can edit the list it is judged against, and an installer writing into a
# personal config tree would be the installer doing the thing the guard forbids.
# Absent is a supported state (the guard's built-in generic set still runs), so
# this is one informational line and never a failure and never a mkdir.
hygiene_list="${PI_ENSEMBLE_PUBLIC_DENYLIST:-$HOME/.config/pi-rukas/public-denylist}"
if [ ! -f "$hygiene_list" ]; then
  # At most two lines: the path, and where the rest of the story lives. A notice
  # this long reads as a failure and gets skimmed.
  echo "==> Privacy guard: no private denylist yet at $hygiene_list (optional; the built-in generic set runs without it)"
  echo "    To add one: one term per line at that path — see docs/troubleshooting.md → \"Public repository hygiene\"."
fi

cat <<EOF

==> Install complete.

Next steps:
  - **Sandboxed mode (recommended)**: in any git repo, run \`pi-rukas\`
    to launch Pi inside a Docker container. Zero permission prompts inside.
    Your host \`~/.vipune/\` and \`~/.pi/agent/ensemble-runs/\` are bind-
    mounted in, so memories and transcripts survive across host + container.
  - **Host mode (legacy)**: in any git repo, run \`pi\` directly. Uses the
    layered permission system; expect interactive prompts on novel commands.
  - See \`/ensemble-debug\` (inside Pi) for the live configuration overview.
  - Configure subagent models with \`/ensemble-model\`.
  - Inside a project, run /mcp to confirm codebase_memory is connected (7 direct tools).
  - One-shot index per project on first use:
      mcp__codebase_memory__index_repository({repo_path: "."})
    The file watcher keeps it current after that.
EOF
