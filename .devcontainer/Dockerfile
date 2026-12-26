# syntax=docker/dockerfile:1.6
#
# pi-rukas sandboxed runtime
# =============================
#
# A devcontainer-style image that bakes in every CLI pi-rukas's role
# prompts assume on $PATH. The container fence IS the trust boundary —
# inside, PI_ENSEMBLE_SANDBOX_MODE=1 disables all per-call permission gating
# (see extension/src/permission-guard.ts). State that should survive across
# sessions (vipune memories, ensemble-models.json, transcripts, MCP config)
# is bind-mounted from the host by the wrapper script bin/pi-rukas — see
# that script + .devcontainer/devcontainer.json for the mount shape.
#
# Build:  docker build -t ghcr.io/trail-openers/pi-rukas:latest .devcontainer/
# Launch: pi-rukas    (from any project root on the host)

ARG VARIANT=ubuntu-24.04
FROM mcr.microsoft.com/devcontainers/base:${VARIANT}

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

# -----------------------------------------------------------------------------
# 1. System packages (as root)
# -----------------------------------------------------------------------------
USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl wget gnupg lsb-release \
      git jq tree less unzip xz-utils \
      build-essential pkg-config libssl-dev \
      python3 python3-pip \
      sudo \
      ripgrep fd-find \
      docker-compose-v2 \
      util-linux \
      tini \
    && rm -rf /var/lib/apt/lists/* \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd
# Docker: CLI only (we never spawn the daemon inside the container — the
# wrapper bind-mounts the HOST docker socket by default,
# unless opted out with PI_ENSEMBLE_NO_DOCKER_SOCKET=1, and
# our CLI calls become sibling containers on the host daemon). Enables
# docker-based MCP servers in .pi/mcp.json (e.g. `docker run -i some-db-mcp`).
# Ubuntu ships no CLI-only docker package: `docker.io` is the engine and
# hard-depends on containerd, iptables and dockerd (~0.3 GB of binaries no
# container here ever runs). So the `docker` binary is extracted from the
# docker.io deb below — which also means the `docker.io` package name must
# not reappear in an apt list (test-dockerfile-pins.ts gates it) — and
# `docker compose` comes from Ubuntu's `docker-compose-v2` cli-plugin.
# util-linux: brings `setpriv` for the entrypoint's root → vscode drop.
# ripgrep + fd-find: Pi's built-in rg/search tooling looks for `rg` and `fd`
# on $PATH and self-downloads them into ~/.pi/agent/bin/ on first run if
# missing — which (a) slows first start by ~10s, (b) needs network at boot.
# Baking them in eliminates both. Ubuntu's `fd-find` package installs the
# binary as `fdfind` to avoid a conflict with `fdupes-fd`; we symlink to `fd`
# so Pi finds it without renaming.

# -----------------------------------------------------------------------------
# 2. GitHub CLI
# -----------------------------------------------------------------------------
RUN install -m 0755 -d /etc/apt/keyrings \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
       -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && chmod a+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
       > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y gh \
    && rm -rf /var/lib/apt/lists/*

# glab — GitLab CLI. Installed via the latest release deb from GitLab's
# release assets. The install script (docs/installation.sh) was removed from
# the repo (404), so we resolve the latest version via the GitLab API and
# download the deb directly. This avoids pinning a version in the Dockerfile
# while still getting the current release (what the forge CLI needs for
# dual-forge support, #608). Same supply-chain posture as the bun/curl
# installs below.
RUN GLAB_VERSION=$(curl -fsSL "https://gitlab.com/api/v4/projects/gitlab-org%2Fcli/releases" \
      | jq -r '.[0].tag_name' | sed 's/^v//') \
    && ARCH="${TARGETARCH:-$(dpkg --print-architecture)}" \
    && curl -fsSL "https://gitlab.com/gitlab-org/cli/-/releases/v${GLAB_VERSION}/downloads/glab_${GLAB_VERSION}_linux_${ARCH}.deb" \
       -o /tmp/glab.deb \
    && dpkg -i /tmp/glab.deb \
    && rm /tmp/glab.deb \
    && command -v glab

# -----------------------------------------------------------------------------
# 3. Node 22 (NodeSource) + bun (latest)
# -----------------------------------------------------------------------------
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y nodejs \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g npm@latest

# bun — install system-wide (the upstream installer drops into $HOME by default
# which would land in /root and not be visible to the vscode user).
RUN curl -fsSL https://bun.sh/install | BUN_INSTALL=/usr/local bash \
    && chmod +x /usr/local/bin/bun \
    && bun --version

# -----------------------------------------------------------------------------
# 4. Rust toolchain (system-wide) — needed for vipune + oo
# -----------------------------------------------------------------------------
ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:$PATH
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable \
    && rustup component add rustfmt clippy \
    && chmod -R a+rwX "$CARGO_HOME" "$RUSTUP_HOME"
# Any later `cargo install` repopulates the registry cache; every purge of it
# in this image lives in the RUN that creates it (a later `rm` layer leaves
# the bytes in the earlier layer and shrinks nothing).

# -----------------------------------------------------------------------------
# 5. CLI prerequisites (system-wide where possible)
# -----------------------------------------------------------------------------

# Pi (per https://pi.dev/docs/latest/quickstart)
# Pinned to the install floor 1.0.0 (docs/pi-compatibility.md MIN_PI_VERSION).
# The floor (docs/pi-compatibility.md) and this line are cross-checked by
# test-dockerfile-pins.ts; the separate "last verified" claim in
# docs/pi-compatibility.md is cross-checked by test-pi-version-drift.ts —
# re-run the relevant gate when the built image's pi changes.
# 1.0.0 is the first release with native MCP (mcp.json) and the `-e
# builtin:mcp` flag that pi-rukas's subagent spawn path relies on (issue
# #959). The 4-day npm embargo was temporarily overridden for this upgrade
# (operator decision 2026-10-02; supply-chain check done); the override
# lived in extension/bunfig.toml minimumReleaseAgeExcludes and was removed
# in #963 once the embargo lifted.
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.0.0 \
    && npm cache clean --force \
    && rm -rf /root/.npm

# ctx7 — current library docs
RUN { npm install -g --ignore-scripts ctx7 || true; } \
    && npm cache clean --force \
    && rm -rf /root/.npm

# vipune — cross-session memory
RUN cargo install vipune \
    && install -m 0755 /usr/local/cargo/bin/vipune /usr/local/bin/vipune \
    && rm -rf /usr/local/cargo/registry

# oo (double-o) — context-efficient wrapper for chatty CLIs
# Pinned at 0.5.0 (#715).
RUN cargo install double-o --version 0.5.0 \
    && install -m 0755 /usr/local/cargo/bin/oo /usr/local/bin/oo \
    && rm -rf /usr/local/cargo/registry

# codebase-memory-mcp — knowledge-graph code indexer (ships as a static binary)
# The upstream installer auto-detects arch and drops to ~/.local/bin/. We
# install as root then move to /usr/local/bin so it's on PATH for any user.
RUN curl -fsSL https://raw.githubusercontent.com/DeusData/codebase-memory-mcp/main/install.sh \
      | bash || true \
    && if [ -x /root/.local/bin/codebase-memory-mcp ]; then \
         install -m 0755 /root/.local/bin/codebase-memory-mcp /usr/local/bin/codebase-memory-mcp \
         && rm -f /root/.local/bin/codebase-memory-mcp; \
       fi \
    && rm -rf /root/.local/share /root/.local/bin /root/.cache/ort.pyke.io

# parallel-cli — web research tool for the @explore role. Subcommands:
# search / fetch / research run|poll. Auth via PARALLEL_API_KEY env (auto-
# forwarded by bin/pi-rukas). Linux install path per
# https://github.com/parallel-web/parallel-web-tools. Soft-fail consistent
# with ctx7 above so an upstream npm hiccup doesn't break the whole image
# build; @explore's prompt surfaces the missing-binary case to the user
# (instead of letting agents fall back to bare `curl` scraping).
#
# Unlike most globals here, parallel-web-cli ships as a thin npm wrapper
# whose postinstall (scripts/install.js) downloads the checksum-pinned
# platform binary from GitHub Releases and verifies its SHA256 sum.
# With --ignore-scripts (used for most other packages) this hook is skipped,
# leaving a non-functional stub on PATH that errors at runtime with
# "binary not found". We therefore omit --ignore-scripts here so the
# postinstall hook runs and pulls the binary from
# github.com/parallel-web/parallel-web-tools/releases.
# `|| true` is preserved so a transient GitHub outage doesn't break the build.
RUN { npm install -g parallel-web-cli || true; } \
    && npm cache clean --force \
    && rm -rf /root/.npm

# -----------------------------------------------------------------------------
# 5b. Docker CLI (no engine)
#     Above the repo COPY because it reads no checkout file, and in its own
#     RUN because apt never installs the deb — it only downloads it, so the
#     engine's binaries never reach a layer of this image.
# -----------------------------------------------------------------------------
RUN set -e; tmp="$(mktemp -d)"; cd "$tmp" \
    && apt-get update \
    && apt-get download docker.io \
    && dpkg-deb -x docker.io_*.deb ./d \
    && install -m 0755 ./d/usr/bin/docker /usr/local/bin/docker \
    && cd / && rm -rf "$tmp" /var/lib/apt/lists/* \
    && command -v docker && docker --version && docker compose version \
    && ! test -e /usr/bin/dockerd && ! test -e /usr/bin/containerd
# -----------------------------------------------------------------------------
# 6. Pre-fetch vipune's embedding model so it needs no network at first run
#    Sits ABOVE the repo COPY: nothing here reads the checkout, so below it the
#    pip install, the download and the seed copy would re-run on every merge.
# -----------------------------------------------------------------------------
# vipune downloads BAAI/bge-small-en-v1.5 from HuggingFace on its first
# semantic-search call, and its HTTP client 404s on the pinned revision, so the
# model is fetched here instead: into the vscode user's standard HF cache and
# into /opt/hf-cache-seed/, which the entrypoint copies into a cache volume that
# masked the image's copy.
#
# The huggingface_hub pin is exact because 2.x renamed the `huggingface-cli`
# console script to `hf`: a range could move to a major that ships neither name
# this step uses.
USER root
RUN pip3 install --no-cache-dir --break-system-packages "huggingface_hub==1.33.0" \
    && rm -rf /root/.cache/pip
# `set -e` and no fallback on any step: a pre-fetch that cannot fetch fails the
# build. The assertions are the other half — a download that exits 0 having
# written nothing is still a failed pre-fetch.
#
# HF_HUB_DISABLE_XET=1 is load-bearing: with the xet transport (the default)
# the blobs are written as links into a staging tree outside hub/, so the seed
# — which copies hub/ — would ship links pointing at nothing. With xet off they
# are real files under hub/blobs and the cache is self-contained.
#
# The refs/<sha> write covers the other half of vipune's resolver: it resolves a
# pinned revision by reading hub/models--…--/refs/<sha>, and
# `hf download --revision <sha>` materialises snapshots/<sha>/ without writing
# that ref — offline, the miss is the 404. The assertions below test the files
# vipune actually opens: onnx/model.onnx and tokenizer.json (both reached
# through the snapshot symlink, which `test -s` follows, so a dangling link
# fails), plus the ref.
USER vscode
RUN set -e; HF_HUB_DISABLE_XET=1 hf download \
      BAAI/bge-small-en-v1.5 \
      --revision 5c38ec7c405ec4b44b94cc5a9bb96e735b38267a \
      --cache-dir /home/vscode/.cache/huggingface/hub \
    && mkdir -p /home/vscode/.cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/refs \
    && printf '%s' 5c38ec7c405ec4b44b94cc5a9bb96e735b38267a > /home/vscode/.cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/refs/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a \
    && test -f /home/vscode/.cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/refs/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a \
    && test -s /home/vscode/.cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/refs/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a \
    && test -f /home/vscode/.cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/snapshots/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/onnx/model.onnx \
    && test -s /home/vscode/.cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/snapshots/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/onnx/model.onnx \
    && test -f /home/vscode/.cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/snapshots/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/tokenizer.json \
    && test -s /home/vscode/.cache/huggingface/hub/models--BAAI--bge-small-en-v1.5/snapshots/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/tokenizer.json
# With no thread count set, onnxruntime pins one pool thread per host core. Under
# a cgroup cpuset most of those CPUs are not the container's, and every vipune
# call logs an error per thread to stderr, which agents read. onnxruntime reads
# this variable itself and sets no affinity for an explicit count. One thread
# also keeps concurrent vipune calls inside a container's CPU limit.
ENV ORT_INTRA_OP_NUM_THREADS=1
# Smoke: exit status decides. A non-zero `vipune add` or `vipune search` fails
# the build whatever it printed — a vipune that cannot load its model exits 101
# with empty stderr, so an empty-stderr check alone would pass a broken image.
# stderr is judged too, and one line is tolerated: under QEMU emulation the
# onnxruntime cpu probe cannot read the vendor id and warns on every call.
# The filter strips ANSI escapes, then drops only a line that IS that warning,
# matched at both ends on its complete text — the bare
# `onnxruntime cpuid_info warning: Unknown CPU vendor. cpuinfo_vendor value: <n>`,
# the number being the enum the probe could not resolve. The leading anchor is as
# load-bearing as the trailing one: an error and the warning can arrive joined on
# ONE line behind an ANSI reset, and an end-only anchor then matches that whole line
# and deletes the error with it. A substring drop is worse still — a line that merely
# QUOTES the warning, a model-load failure or a pybind rethrow among them, carries
# that text inside its own report and would be deleted anyway, so a broken-model image
# publishes. Lines left empty by the ANSI strip are no residue: the logger closes a
# record with a bare `\x1b[0m` and that is not an error. Anything else fails.
# The search hit is grepped from the unfiltered stdout file, after the stderr
# judgement, so filtering can never mask a search that found nothing.
# `timeout` (coreutils, Essential on the Ubuntu base) bounds each call: a hung
# vipune exits 124, which the `|| f=1` path reports like any other failure
# instead of stalling the image build in silence.
RUN d="$(mktemp -d)"; export VIPUNE_DATABASE_PATH="$d/smoke.db"; f=; \
    timeout 60 vipune add "image smoke" >/dev/null 2>"$d/err" || f=1; \
    timeout 60 vipune search "image smoke" --json >"$d/out" 2>>"$d/err" || f=1; \
    if [ -n "$f" ]; then cat "$d/err" >&2; echo "vipune smoke: vipune exited non-zero" >&2; exit 1; fi; \
    sed 's/\x1b\[[0-9;]*m//g;/^[[:space:]]*$/d' "$d/err" >"$d/clean" || { echo "vipune smoke: stderr unreadable" >&2; exit 1; }; \
    grep -E -v '^onnxruntime cpuid_info warning: Unknown CPU vendor\. cpuinfo_vendor value: [0-9]+$' "$d/clean" >"$d/rest" || true; \
    if [ -s "$d/rest" ]; then cat "$d/err" >&2; echo "vipune smoke: unexpected stderr" >&2; exit 1; fi; \
    grep -q '"image smoke"' "$d/out" || { echo "vipune smoke: search did not find the memory" >&2; exit 1; }; \
    rm -rf "$d"
# No `if [ -d ]` guard: the pre-fetch step guarantees the cache exists, so a missing
# seed dir IS a broken image. `cp -a` keeps the modes the entrypoint's `cp -a`
# later has to reproduce. The refs check is `test -f` as well as `test -s`: the
# ref is a small text file and a directory satisfies `-s` alone.
USER root
RUN set -e; cp -a /home/vscode/.cache/huggingface /opt/hf-cache-seed \
    && chown -R vscode:vscode /opt/hf-cache-seed \
    && test -f /opt/hf-cache-seed/hub/models--BAAI--bge-small-en-v1.5/refs/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a \
    && test -s /opt/hf-cache-seed/hub/models--BAAI--bge-small-en-v1.5/refs/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a \
    && test -f /opt/hf-cache-seed/hub/models--BAAI--bge-small-en-v1.5/snapshots/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/onnx/model.onnx \
    && test -s /opt/hf-cache-seed/hub/models--BAAI--bge-small-en-v1.5/snapshots/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/onnx/model.onnx \
    && test -f /opt/hf-cache-seed/hub/models--BAAI--bge-small-en-v1.5/snapshots/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/tokenizer.json \
    && test -s /opt/hf-cache-seed/hub/models--BAAI--bge-small-en-v1.5/snapshots/5c38ec7c405ec4b44b94cc5a9bb96e735b38267a/tokenizer.json

# -----------------------------------------------------------------------------
# 7. Copy pi-rukas repo + pi install it
#    Layout chosen so the repo is read-only image content; user state lives
#    in volumes (bind-mounted by the wrapper / devcontainer.json).
# -----------------------------------------------------------------------------
ENV PI_ENSEMBLE_DIR=/opt/pi-rukas
COPY --chown=vscode:vscode . ${PI_ENSEMBLE_DIR}

# #1306 / #1326 — bake the git commit this image was built from, so
# `pi-rukas-headless --capabilities` and the --json result's `buildCommit`
# can name it. publish-image.yml passes it as a build arg (a RUN step does
# not see the workflow's GITHUB_SHA otherwise); a local `docker build`
# without it bakes nothing and the build reports a null commit. Only a full
# 40-hex SHA is written: a host runs `git merge-base --is-ancestor` on it.
# The marker lives under .pi/ (gitignored), so it never lands in a PR.
ARG GITHUB_SHA=
RUN set -e; if printf '%s' "$GITHUB_SHA" | grep -Eq '^[0-9a-f]{40}$'; then \
      mkdir -p ${PI_ENSEMBLE_DIR}/.pi \
      && printf '%s\n' "$GITHUB_SHA" > ${PI_ENSEMBLE_DIR}/.pi/pi-rukas-commit; \
    fi

# Drop to vscode user for state setup: `pi install` and the MCP and retry
# settings below live under ~/.pi/agent (the user's home, not root).
USER vscode
ENV PATH=/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    HOME=/home/vscode

# Bring extension deps into the image (no network at runtime needed for `bun install`).
RUN cd ${PI_ENSEMBLE_DIR}/extension && bun install --frozen-lockfile

# Register the repo as a pi package. A local-path install does not run the
# package's postinstall, so the prompt build is explicit here. The build
# context has no .git: the image holds the tree it was given.
RUN cd ${PI_ENSEMBLE_DIR} && bash build.sh standard \
    && pi install ${PI_ENSEMBLE_DIR} \
    && test -s dist/prompts/standard/developer.md

# The codebase_memory MCP entry (native MCP, docs/mcp.md), and the provider
# retry defaults (docs/configuration.md): without them Pi makes no request-level retry.
RUN mkdir -p "$HOME/.pi/agent" \
    && printf '%s\n' '{"mcpServers":{"codebase_memory":{"command":"codebase-memory-mcp","args":[],"exposure":"direct"}},"autoEnableCodemode":false}' > "$HOME/.pi/agent/mcp.json" \
    && chmod 600 "$HOME/.pi/agent/mcp.json" \
    && S="$HOME/.pi/agent/settings.json" \
    && { [ -f "$S" ] || echo '{}' > "$S"; } \
    && jq '.retry.provider.timeoutMs = 600000 | .retry.provider.maxRetries = 3 | .httpIdleTimeoutMs = 300000' "$S" > "$S.tmp" && mv "$S.tmp" "$S"

# Fail the build if pi cannot load the extension from the package it registered:
# the install itself never runs it. The package path in settings.json is relative
# to the agent dir, so the check runs in the real agent dir, and the files that
# start writes (auth, sessions, caches) are deleted again afterwards.
RUN touch /tmp/rpc-mark \
    && { echo '{"type":"get_commands"}' | timeout 300 pi --mode rpc > /tmp/rpc-out 2>/dev/null; true; } \
    && grep -q '"name":"work-lean"' /tmp/rpc-out \
    && find "$HOME/.pi/agent" -newer /tmp/rpc-mark -type f ! -name settings.json ! -name mcp.json -delete \
    && rm -f /tmp/rpc-mark /tmp/rpc-out

# Fail the build if pi-mcp-adapter survived the install (both layouts —
# npm + extensions). A lingering adapter registers /mcp and REPLACES native
# MCP for the whole session, so its presence in the image would silently
# disable the mcp.json wiring written above. This step makes the adapter-absence
# contract a hard gate.
RUN test ! -e "$HOME/.pi/agent/npm/node_modules/pi-mcp-adapter" \
    && test ! -e "$HOME/.pi/agent/extensions/pi-mcp-adapter" \
    && echo "pi-mcp-adapter absent in both layouts (native MCP active)"

# pi-rukas-headless (#1024, #1189): the repo is baked at /opt/pi-rukas, which
# is NOT on $PATH — `command -v pi-rukas-headless` in a container found
# nothing, forcing unattended callers to hard-code the image layout. A
# /usr/local/bin link (already on PATH) gives a stable name; the wrapper at
# /opt/pi-rukas/bin is unchanged. The script resolves its own symlink (#1366);
# the build fails if the PATH name cannot answer --capabilities.
USER root
RUN ln -sf ${PI_ENSEMBLE_DIR}/bin/pi-rukas-headless /usr/local/bin/pi-rukas-headless \
    && pi-rukas-headless --capabilities > /tmp/pi-rukas-caps.json \
    && jq -e .schemaVersion /tmp/pi-rukas-caps.json > /dev/null \
    && rm -f /tmp/pi-rukas-caps.json \
    && echo "pi-rukas-headless on PATH via /usr/local/bin"

# Issue #933 (fresh-host EACCES): bake the state mount points into the image
# as vscode-owned so Docker creates NEW named volumes vscode-owned when the
# launcher falls back to them (bin/pi-rukas build_mounts). When a named volume
# is mounted at a path that didn't exist in the image, Docker creates the
# volume owned by the mount point's owner — here root:root (755), which the
# vscode user (UID 1000) can't write to, crashing pi on first launch in a
# fresh sandbox. This mkdir (as vscode) fixes volumes created from now on; the
# entrypoint repairs PRE-EXISTING root-owned volumes. Mirrors the entrypoint
# allowlist and the launcher's PI_ENSEMBLE_VOLUME_MOUNTS derivation.
USER vscode
RUN mkdir -p /home/vscode/.pi/agent/sessions \
             /home/vscode/.pi/agent/ensemble-runs \
             /home/vscode/.pi/agent/review-state \
             /home/vscode/.vipune \
             /home/vscode/.cache \
             /home/vscode/.bun \
             /home/vscode/.cargo
# /commandhistory lives at the filesystem root, outside vscode's write scope;
# create it as root then hand it to vscode (same #933 class — the always-on
# pi-ensemble-history volume would otherwise be root-owned).
USER root
RUN mkdir -p /commandhistory && chown vscode:vscode /commandhistory
USER vscode

# Entrypoint: seed ~/.cache/huggingface from the image's /opt/hf-cache-seed
# if the user's mounted cache is empty (handles named-volume masking).
# The image's final USER must stay root: the entrypoint does root-only
# fixups and drops to vscode itself (see ENTRYPOINT below).
USER root
COPY --chown=vscode:vscode .devcontainer/entrypoint.sh /usr/local/bin/pi-rukas-entrypoint
RUN chmod +x /usr/local/bin/pi-rukas-entrypoint

# -----------------------------------------------------------------------------
# 8. Workspace + sandbox-mode env + entrypoint
# -----------------------------------------------------------------------------
WORKDIR /workspace
ENV PI_ENSEMBLE_SANDBOX_MODE=1

# Entrypoint runs as ROOT briefly to (a) seed the HF cache, (b) chmod the
# host docker socket if bind-mounted (by default, unless opted out with
# PI_ENSEMBLE_NO_DOCKER_SOCKET=1), then drops privileges to vscode via setpriv
# before exec'ing the user command.
# Keeping the entrypoint as root for these one-time fixups is safer than the
# alternatives (sudoers carve-outs, GID guessing across host platforms).
#
# tini is PID 1, not pi. Node never reaps processes it did not spawn, so with
# pi as PID 1 every orphan — a gate's git children after the gate is killed
# at a timeout — stays a zombie and keeps its pid. A pid-limited container
# then cannot fork (`/bin/sh: Cannot fork`, `spawn EAGAIN`) for the rest of
# the cycle (#1256). tini reaps them and forwards signals to pi.
# `-s` registers tini as a child subreaper, so it still reaps when it is not
# PID 1 (`docker run --init` puts docker's own init there), and does not print
# its "not running as PID 1" warning onto the headless NDJSON stderr (#1370).
ENTRYPOINT ["/usr/bin/tini", "-s", "--", "/usr/local/bin/pi-rukas-entrypoint"]

# Default: drop the user into `pi` directly. The wrapper script overrides via
# `pi-rukas shell` for a bash prompt instead.
CMD ["pi"]
