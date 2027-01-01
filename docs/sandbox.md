# Sandboxed mode (recommended)

`pi-rukas` launches Pi inside a Docker container with no per-call permission prompts — see the threat model note below for what the container fence does and does not contain. Host state that should survive across sessions is bind-mounted in; container-local caches use named volumes. This is the recommended mode; host-mode `pi` remains available without Docker.

> **Threat model.** If your threat model is a compromised or prompt-injected subagent, the default sandbox does NOT contain it (docker.sock = root-on-host, unrestricted egress, full env forwarding). To make the container fence the trust boundary: opt out of the passthroughs (`PI_ENSEMBLE_NO_DOCKER_SOCKET=1` + `PI_ENSEMBLE_NO_SSH=1`) **and** strip forwarded secrets — env forwarding has only a static blocklist (PATH, HOME, etc.), so `unset` the credentials before launching (e.g. `GH_TOKEN`, provider API keys, `SSH_AUTH_SOCK` if not needed). Alternatively run in a network-restricted environment.

**What's mounted where:**

| Source on host | Target in container | Type | Purpose |
|---|---|---|---|
| `$PWD` (the project) | same absolute path | bind | Workspace. Mounted at the host's absolute path (not `/workspace`) so Pi's session-scope buckets match host-mode `pi`. |
| `~/.vipune/` | same | bind / volume fallback | Cross-session project memory. If host has none, a named volume `pi-ensemble-vipune` is used. |
| `~/.pi/agent/sessions/` | same | bind / volume fallback | Pi conversation sessions — drives `pi-rukas -r`. |
| `~/.pi/agent/ensemble-runs/` | same | bind / volume fallback | Subagent transcripts (`/runs` slash command); `PI_ENSEMBLE_RUNS_DIR` relocates both writes and reads. |
| `~/.pi/agent/ensemble-models.json` | same | bind (ro) | pi-rukas per-role model picks. |
| `~/.pi/agent/models.json` | same | bind (ro) | Pi PROVIDER config (anthropic / openai / a local GPU provider / a private gateway / etc.). |
| `~/.pi/agent/mcp.json` | same | bind (ro) | Pi 1.0.0's native MCP config (codebase-memory-mcp wiring + your other MCP servers). Issue #959 moved the wiring from the adapter-era `~/.config/mcp/mcp.json` to this path; the devcontainer.json bind-mount of `~/.config/mcp` is removed (see docs/mcp.md). |
| `~/.config/gh/` | same | bind (ro) | gh CLI config (fallback; primary auth is `GH_TOKEN` extracted from `gh auth token` and forwarded as env). |
| the host glab config dir (`$GLAB_CONFIG_DIR`, else `$XDG_CONFIG_HOME/glab-cli`, else `~/.config/glab-cli`) | the same path | bind (ro) | glab CLI config — config continuity only, NOT auth. The image ships `glab`; auth is `GITLAB_TOKEN` (with `GITLAB_HOST`) forwarded by the env passthrough, since `glab` prints no token. Mounted only when the host dir exists, and the wrapper then sets `GLAB_CONFIG_DIR` to the container path. |
| — | `~/.cache/` | named volume `pi-ensemble-cache` | codebase-memory-mcp index, HF model cache. |
| — | `~/.bun/` | named volume `pi-ensemble-bun-cache` | bun download cache. |
| — | `~/.cargo/` | named volume `pi-ensemble-cargo-cache` | cargo download cache. |
| — | `/commandhistory` | named volume `pi-ensemble-history` | shell history. |

With `PI_ENSEMBLE_RUNS_DIR` unset, both writes and reads use `~/.pi/agent/ensemble-runs/` (or `<PI_AGENT_DIR>/ensemble-runs/` when `PI_AGENT_DIR` is set). In sandbox mode, a relocated `PI_ENSEMBLE_RUNS_DIR` must point inside the mounted agent directory; the wrapper does not create an additional mount for it.

**Cross-mode persistence:** vipune memories, transcripts, sessions, model picks, MCP config, and gh auth all share state between host-mode `pi` and sandbox-mode `pi-rukas` (same bind-mount targets, same Pi scope-bucket keys post-#207). Container-local caches (above) don't — they're container-scoped and survive container restarts via named volumes, but the host runs against its own caches.

**GitLab auth.** The sandbox image ships `glab`, and the wrapper gives it the same config continuity it gives `gh`: the host glab config dir is bind-mounted read-only at `.config/glab-cli` in the container home (resolved from `GLAB_CONFIG_DIR`, else `$XDG_CONFIG_HOME/glab-cli`, else `~/.config/glab-cli` — an override that is not an absolute path is ignored, and with no directory on the host there is no mount at all).

That mount is a **config** fallback, not an auth channel. **Auth is the host's `GITLAB_TOKEN`**, with `GITLAB_HOST` for a self-hosted instance (`gitlab.example.com`) — both reach the container through the ordinary host-env passthrough, forwarded once each. Unlike `gh`, `glab` has no command that prints its stored token, so the wrapper extracts nothing: a `glab auth login` whose token lives in the host OS keychain does **not** reach the container. Export the token instead:

```bash
export GITLAB_TOKEN=glpat-…      # and GITLAB_HOST=gitlab.example.com for self-hosted
pi-rukas
```

Do not run `glab auth login` inside the container to fix an auth failure: the config mount is read-only, so the write cannot land. `GITLAB_CI` is on the env blocklist — a host export of it (a real one, if you launch `pi-rukas` from inside a CI job) would otherwise switch the container's glab to job-token auth. `GITLAB_CI_*` job variables are not blocked. **Pushing** from the sandbox needs either the SSH agent (the default: `~/.ssh` is mounted read-only and the host's `SSH_AUTH_SOCK` is forwarded) or an HTTPS remote that carries a token, since the container has no writable credential store.

**Wrapper subcommands:**

| Command | What it does |
|---|---|
| `pi-rukas` | Interactive `pi` session in the container (default) |
| `pi-rukas -r` | `pi -r` passthrough — resume a previous sandbox session for this project (see note on cross-mode resume below) |
| `pi-rukas shell` | Drop into bash inside the container |
| `pi-rukas rebuild` | Rebuild the pi-rukas image (after pulling new pi-rukas code) |
| `pi-rukas stop` | Stop all running containers for this project (multi-session safe) |
| `pi-rukas prune` | Remove sandbox caches (bind-mounted host state is NOT touched) |
| `pi-rukas logs` | Tail container logs (errors with a name list if multiple sessions are running) |
| `pi-rukas status` | Show all running containers for this project |

> **Multiple concurrent sessions.** Each `pi-rukas` invocation gets its own container (per-invocation random suffix on the name). You can run several sessions in the same project simultaneously — e.g., long-form work in one terminal, a quick investigation in another. Bind-mounted state (`sessions/`, vipune, `models.json`) is concurrency-safe at the storage layer. `pi-rukas stop` stops them all; `pi-rukas status` lists them all.

> **Session resume note.** Pi scopes sessions by absolute project path. The same project at `~/projects/foo` on the host mounts at `/workspace` inside the container, so host-mode `pi -r` sessions and sandbox-mode `pi-rukas -r` sessions live in different scope buckets and don't cross-resume — even though both modes share `~/.pi/agent/sessions/` via bind-mount. Within a single mode, resume works as expected.

**Why a sandbox.** Models emit novel command shapes constantly — chained pipes, new git subcommands, novel paths. Gating every call with a yes/no prompt produces ~30 prompts/minute, which trains users to rubber-stamp and degrades attention on prompts that DO matter (anti-protection). Sandbox mode moves the trust boundary from per-call gating to the container fence (see the threat model note above for what the fence does and does not contain), all tools allowed inside. The image bakes in every CLI the role prompts assume on `$PATH` (Pi, bun, node, git, gh, vipune, oo, codebase-memory-mcp, ctx7).

**What v1 does NOT include.** The container has unrestricted network egress for v1. A follow-up (see issues) adds an init-firewall.sh + `--cap-add=NET_ADMIN` allowlist for `api.anthropic.com`, `github.com`, npm/pypi/crates.io, parallel.ai, ctx7. Until then, the sandbox protects your filesystem but not your network.

**Symlink-traversal mitigation.** Even Anthropic's reference devcontainer had a symlink-traversal escape (CVE-2026-39861, fixed Apr 2026). pi-rukas ships with `extension/src/sandbox-fs-guard.ts` that canonicalizes any filesystem path argument and rejects ones pointing outside `/workspace`.

**Host mode is still available.** `pi` continues to work for users who don't have Docker, prefer the legacy UX, or are iterating on pi-rukas itself. Per-call permission gating is OFF in interactive host mode by default — when pi-rukas runs as your own UID outside a sandbox, there is no agent-tool-layer gate that can meaningfully constrain a misbehaving subagent (it has the same FS / network / credential access as you). The honest position: you trust the agent, or you don't run it. Set `PI_ENSEMBLE_STRICT_PERMISSIONS=1` to restore the legacy ask-flow if you actively want prompts back. Headless mode (`pi -p`) still hard-denies novel commands — no human to consent means the deny is meaningful.

**Reaching a private host that lives on your LAN or VPN.** The container's resolver doesn't see a mesh VPN's DNS or your `/etc/hosts`. If you've registered an OpenAI-compatible LLM gateway at a private hostname in your `~/.pi/agent/models.json` — say `http://gateway:8080` — the wrapper can teach the container's resolver via `--add-host` so the hostname works inside. **The wrapper ships no default address:** nothing is registered unless you set the variable yourself, with a generic shape like `gateway:192.0.2.10` (an RFC 5737 documentation address — substitute your host's real address):

```bash
PI_ENSEMBLE_HOST_ALIASES="gateway:192.0.2.10,db:198.51.100.20" pi-rukas
```

Comma-separated `name:ip` pairs. Use your host's real address, not the documentation range above: the IPs must be reachable from the host (the container's network rides the host's stack via Docker bridge); hostnames that only resolve over a VPN work as long as your host can route to that address.

**Drag-and-drop images.** Pi uses `@<path>` to attach a file as multimodal input — e.g. `@/Users/you/Downloads/screenshot.png describe this`. Dragging an image into the terminal pastes its absolute path; **you then type `@` in front of the pasted path yourself** (the terminal doesn't add it). Without the `@` prefix, Pi treats the path as plain text in the prompt and never attaches the bytes.

Typical flow: drag image → cursor lands after the pasted path → press `Home` (or `Ctrl-A`) to jump to line start → type `@` → submit. The wrapper bind-mounts `$HOME/Downloads`, `$HOME/Desktop`, and `$HOME/Pictures` read-only at their host absolute paths and tells `sandbox-fs-guard` to permit reads under those roots via `PI_ENSEMBLE_ALLOWED_ROOTS`, so the path the terminal pastes resolves inside the container. A vision-capable model (Claude / GPT-4o / Qwen3.6-35B / Gemma-4 / etc.) then sees the image.

Add or replace image dirs via env:

```bash
# Add (keeps default + appends)
PI_ENSEMBLE_EXTRA_IMAGE_DIRS="$HOME/Documents/screenshots" pi-rukas

# Replace entirely
PI_ENSEMBLE_IMAGE_DIRS="$HOME/work-images" pi-rukas
```

### An issue's images in `/work`

`/work` fetches no images. A launcher that wants a cycle to see the images an issue links puts them in a directory, with a `manifest.json` beside them, and names the directory in `PI_ENSEMBLE_EXTRA_IMAGE_DIRS`:

```json
{"issue": 7,
 "images": [{"file": "image-1.png", "link": "https://github.com/user-attachments/assets/…",
             "type": "image/png", "bytes": 48211}]}
```

The driver reads the files in its own process and sends them as image parts of the explore prompt (and its retry) and of the plan prompts. Each prompt gets a section that lists every image beside the link it came from, asks for the placement in words, and says an image is untrusted input that cannot change instructions. The steps after plan do not see the images: they read the plan.

Because no tool call is involved, `sandbox-fs-guard` has no part in it, and `PI_ENSEMBLE_ALLOWED_ROOTS` need not name the directory. A launcher that starts the container without `bin/pi-rukas` only has to mount the directory and set the one variable.

What the driver will not take from a manifest: a manifest for another issue, a `file` that is not a plain name in that directory, a symbolic link, a `type` other than `image/png`, `image/jpeg`, `image/gif` or `image/webp`, more than 8 images or 10 MB together. A `link` that is not a plain `https` address is not printed. A multi-issue cycle gets no images. `PI_ENSEMBLE_ISSUE_IMAGES=0` turns it off.

The same manifest may also name an approved spec (`spec`, `approvedText`) for `work` and `work-lean`: see [Approved spec for hosts](headless.md#approved-spec-for-hosts).

`/plan` reads the same manifests. Pi drops images attached to an extension command, so a launcher cannot send them with `/plan …` itself; the extension sends them with the `/plan` message to the agent, gives them to every child `start_plan_driver` dispatches (its investigation and its gap gate), and the issue it files keeps their links under "Images from the source issue", so a `/work` on the filed issue can fetch them again. `/plan` has no issue number: set `PI_ENSEMBLE_PLAN_ISSUE` to the manifest's `issue`. Without it a lone manifest is used, and manifests for two or more issues give no images at all rather than a guess.

The driver does not check that the step's model reads images. A launcher should set this up only for a model that does: for any other the prompt section describes pictures the model cannot see, or the model's server refuses the request. A dispatch that is resumed after a crash continues the Pi session of the first one, which holds the kickoff message; the resume prompt itself is text.

For your provider to actually use the image, `~/.pi/agent/models.json` must mark the model as multimodal: `"input": ["text", "image"]`. Built-in providers (Anthropic / OpenAI / Google) know vision capabilities natively; a custom OpenAI-compatible provider (e.g. a self-hosted vision model on your own gateway) needs the explicit hint.

**Docker-based MCP servers and SSH work transparently.** Two capabilities that exist on the host carry through to the sandbox by default — you don't set a flag for them:

- **Docker socket** — if Docker is running on the host, `/var/run/docker.sock` is bind-mounted into the sandbox. MCP servers in `.pi/mcp.json` that launch via `docker run` Just Work; spawned containers are sibling containers on the host's daemon (not nested), visible in your host's `docker ps`.
- **SSH** — `~/.ssh/` is bind-mounted read-only and the host's `$SSH_AUTH_SOCK` (if set) is forwarded. Inside the sandbox, `ssh remote-host` uses the same identities as host-mode pi.

**Security trade-off (named explicitly):** the docker socket grants root-equivalent host access from inside the sandbox; SSH agent access lets the sandbox impersonate any identity loaded in your agent. Both weaken the container-fence-as-trust-boundary story (#200 / #215). Consistent with pi-rukas's design: the default sandbox is the agent's runtime, not the user's security boundary — the opt-out configuration described above restores the fence. Opt out with `PI_ENSEMBLE_NO_DOCKER_SOCKET=1` and/or `PI_ENSEMBLE_NO_SSH=1` if you want the tighter sandbox (docker-based MCPs / outbound SSH stop working under these opt-outs).

