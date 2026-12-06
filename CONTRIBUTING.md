# Contributing to pi-rukas

Thanks for the interest. This is an alpha-status project — the API will change
before 1.0, and the maintainer (one person, hobby cadence) reserves the right
to redirect any contribution toward the project's existing shape.

## Dev setup

```bash
git clone https://github.com/trail-openers/pi-rukas.git
cd pi-rukas
./install.sh
```

The installer runs preflight checks for required CLIs (`pi`, `bun`, `git`,
`gh`, `vipune`, `oo`, `jq`) — if any are missing you'll get a named list
with install hints. `codebase-memory-mcp` is installed separately as an MCP
server (see README → Prerequisites / Using MCP servers). See README →
Prerequisites for the full table.

## Build, test, lint

| Command | What it does |
|---|---|
| `bun run build` | Assembles per-role system prompts from `modules/` + `manifests/` + `agents-base/` into `dist/prompts/standard/`. |
| `cd extension && bun install` | Installs extension deps. |
| `cd extension && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | Type-check. |
| `cd extension && bun run check` | Biome (lint + format check). |
| `cd extension && bun run format` | Apply biome format fixes. |
| `cd extension && bun run smoke-tests/test-command-flow.ts` | Integration smoke (offline) — slash commands and tools registered, sticky PM preamble. |
| `cd extension && bun run smoke-tests/test-lens-review.ts` | Unit smoke for six-pass review synthesis (offline). |
| `cd extension && bun run smoke-tests/test-models.ts` | Unit smoke for model resolution priority (offline). |
| `cd extension && bun run smoke-tests/test-runs.ts` | Unit smoke for transcript browsing (offline). |
| `cd extension && bun run smoke-tests/test-progress.ts` | Unit smoke for per-child live-progress rendering (offline). |
| `cd extension && bun run smoke-tests/test-dispatch-deck.ts` | Unit smoke for the live dispatch deck (#117): one setStatus key per child, insertion-order stable via sequence-prefixed keys, row formatting, opt-out (offline). |
| `cd extension && bun run smoke-tests/test-lifecycle-events.ts` | Unit smoke for dispatch lifecycle scrollback entries (#118): dispatched/completed/failed formatting + opt-out (offline). |
| `cd extension && bun run smoke-tests/test-dispatch-peek.ts` | Unit smoke for `dispatch_peek` introspection tool (#21): renderPeek shapes, lastText truncation, insertion-order (offline). |
| `cd extension && bun run smoke-tests/test-prune.ts` | Unit smoke for transcript auto-prune (offline). |
| `cd extension && bun run smoke-tests/test-async-dispatch.ts` | Unit smoke for the async-job registry + push-callback delivery (offline). |
| `cd extension && bun run smoke-tests/test-cancel.ts` | Unit smoke for tool cancellation (offline). |
| `cd extension && bun run smoke-tests/test-file-size-limit.ts` | File-size ratchet (#171, AGENTS.md §12) — fails if any `extension/src` or `extension/smoke-tests` `.ts` file exceeds 500 lines (offline). |
| `cd extension && bun run smoke-tests/test-lean-size-cap.ts` | Lean size cap — fails if `extension/src/lean/` plus its `extension/src/lean-*` siblings (files or directories) exceed the one 38,000-line hard cap AGENTS.md §6 states; prints both set totals, the total and the headroom on every run (offline). The rule module is `smoke-tests/lib/lean-size-gate.ts`; `test-lean-size-cap-membership.ts` pins its membership, the fail-closed file arms and the no-env cap. |
| `cd extension && bun run smoke-tests/test-spawn-live.ts` | **Live** — spawns a real Pi child, costs a few cents. |
| `cd extension && bun run smoke-tests/test-parallel-live.ts` | **Live** — three concurrent children. |
| `cd extension && bun run smoke-tests/test-progress-live.ts` | **Live** — multi-turn child verifies progress callbacks. |
| `cd extension && bun run smoke-tests/test-lens-review-live.ts` | **Live** — full six-pass review against a synthetic diff (~$0.02). |

CI runs the offline tests on every push and PR, split across 4 matrix shards (`shard: [0, 1, 2, 3]`) of the sorted offline list — shard `s` takes the files at 0-based index `i` where `i % 4 == s`. The shards run beside the type-check/lint job rather than after it, and each shard runs `bun run build` first because `dist/prompts/` is gitignored and not shared between jobs. The single required check is `quality-gate`, which needs every shard and the type-check/lint job and fails unless all of them succeeded. Live tests run on the dev machine only and cost real tokens — gate them to changes in `spawn.ts` or Pi version bumps.

## What lives where

| Concern | Path | Rebuild after edit? |
|---|---|---|
| Slash-command bodies | `pi-prompts/*.md` | No — read at runtime |
| Per-role system prompts (source) | `agents-base/*.md`, `modules/**/*.md`, `manifests/*.manifest` | Yes — `bun run build` |
| Per-role permission matrix source | `agents.json` | Yes — `bun run build` |
| Skills | `skill/<name>/SKILL.md` | No — symlinked into `~/.pi/agent/skills/` |
| Extension code | `extension/src/*.ts`, `extension/index.ts` | No — Pi loads via jiti on next launch |
| Built artefacts | `dist/prompts/standard/*.md` | **Gitignored** — generated by `bun run build` at install time (`./install.sh`) on each host, and by CI before tests. Don't commit `dist/`; the source-of-truth files (modules, manifests, agents-base, agents.json) are what you commit. Run `bun run build` locally to validate your edits assemble cleanly. |
| Runtime data | `~/.pi/agent/ensemble-runs/`, `~/.pi/agent/ensemble-models.json` | (runtime state, not in repo) |

### The role model

pi-rukas has exactly **six roles** (issue #104):

| Role | Used by | Set via |
|---|---|---|
| `project-manager` | The parent Pi session (the orchestrator) | Fallback in `permission-guard.ts` when `PI_ENSEMBLE_ROLE` is unset |
| `developer` | Subagent | `spawn.ts` sets `PI_ENSEMBLE_ROLE=developer` for the child process |
| `ops` | Subagent | Same — `PI_ENSEMBLE_ROLE=ops` |
| `explore` | Subagent | Same |
| `code-review-specialist` | Subagent | Same |
| `adversarial-developer` | Subagent | Same |

There is no `default` role. The parent Pi session is *always* `project-manager` at the permission layer. Whether the parent is in PM doctrine mode (sticky preamble injected on every turn) is a separate state machine controlled by `pmModeActive` in `commands.ts`, triggered by slash commands (`/work`, `/start`, …). Doctrine activation and permission identity are independent: the permissions are what the orchestrator CAN do; the doctrine controls what it SHOULD do at any given moment.

### Adding tools to agents

**CLI-backed tools** (the current pattern for most prerequisites):

- Add command pattern to `agents.json` under `agent.<role>.permission.bash`
- Add to the 'Tool Access' section in `agents-base/<role>.md`
- Run `bun run build` to regenerate role-specific prompts

Examples: `vipune`, `ctx7`, `gh`, `oo`, `parallel-cli`, `jq`, `sqlite3 -readonly`.

#### Bash subcommand permission patterns

`agents.json` `agent.<role>.permission.bash` is a nested object keyed on
*command prefix patterns*. `permission-guard.ts` resolves a verdict for every
bash invocation by matching the command against these patterns; longest prefix
wins. Pattern grammar:

| Pattern | Meaning | Example match |
|---|---|---|
| `"vipune *"` (trailing ` *`) | word-boundary prefix | `vipune`, `vipune search foo`, `vipune add "x"` |
| `"which*"` (trailing `*`, no space) | loose prefix | `which`, `which python`, `whichever` |
| `"oo init"` (no wildcard) | exact match | `oo init` only |
| `"*"` (catch-all) | fallback when no other pattern matches | anything not matched above |

Verdict values: `"allow"`, `"deny"`, `"ask"`. Most specific (longest) pattern
wins, with the bare `"*"` only consulted last.

**Injection-vector refusal**: a command containing `` ` ``, `$`, `;`, `&`,
`|`, `<`, `>`, or a newline is *never* matched against any wildcard pattern —
it always falls through to interactive prompt (or deny in headless mode). This
prevents `&&`-chained / `$(...)`-substituted commands from sneaking past a
broad allow rule.

**Quoted arguments are transparent**: `vipune add "lorem ipsum"` extracts to
the prefix `vipune add` and matches `"vipune add *"`. Quote characters
inside argument values are not injection vectors.

**Decision-cache drop of unsafe-prefix patterns**: the drop of an unsafe
prefix happens in the decision-cache layer
(`extension/src/permission-decision-cache.ts`), not in pattern authoring.
`agents.json`-side matching (`matchBashSubcommand` in
`extension/src/bash-command-parser.ts`) matches whatever pattern the
operator wrote against the incoming command — an operator-authored pattern is
not rejected at the matcher level. The drop applies only to the persisted
`"Allow always"` / `"Deny always"` cache in `.pi/decisions.json`. At load time,
`classifyDecisionKey` marks a `bash:<prefix> *` key whose prefix contains an
unsafe character as `"unsafe-pattern"` and `loadPersistedDecisions` drops the
entry silently (trace-only). At lookup time, `isSafeBashPatternKey` is checked
in both `lookupCachedToolDecision` and `lookupCachedBrokerDecision`, so a
residual unsafe-pattern key is skipped at match time even if it had survived a
load. The unsafe set is `BASH_PATTERN_UNSAFE_CHARS`
(`['"`*?\[\]{}|&;<>\$]`) — a superset of the matcher-level injection chars
above, which additionally cover quoting and globbing characters (`'`, `"`,
`*`, `?`, `[`, `]`, `{`, `}`). The write path degrades rather than silently drops:
`getBashAlwaysScope` returns `null` for a command whose extracted prefix
contains an unsafe character, the UI label falls back to a bare
`"Allow always"` (no `(prefix *)` suffix), and the stored key is
`bash:exact:<sha256>` of the full command rather than a pattern key.

The extractor knows about a small set of process wrappers (`timeout`, `time`,
`nice -n N`, `nohup`, `stdbuf`, `command`, `builtin`, `exec`, `env`) and
leading `KEY=value` env-var assignments — these are stripped before the prefix
is taken, so `timeout 30 npm test` is permitted by `"npm test *"`. Multi-level
CLI tools like `git`, `npm`, `cargo`, `oo`, `gh` produce 2-3 token prefixes
(`git commit`, `oo gh issue`).

**Bare-vs-`oo` doctrine** (issue #96): when adding bash entries for a new
command, choose ONE canonical form per command — don't redundantly grant both
bare and `oo`-wrapped variants. Rule of thumb:

- **Bare** for short or action-required raw output: `git status`, `git
  branch`, `git rev-parse`, `git config --get`, `vipune`, single-line reads.
- **`oo` wrapper** for verbose output the agent only needs as a summary:
  `oo git log`, `oo git diff`, `oo cargo test`, `oo gh issue list`,
  multi-line / multi-KB output.
- `oo` is a context-saver, not a security boundary — never use it to "soft
  deny" something. If a command should be denied, deny it.

The PM role's allowlist is the reference implementation of this rule
(`agents.json` `agent.project-manager.permission.bash`).

**MCP-backed tools** (for tools that can't safely be CLI-wrapped, e.g., database servers):

- Define the MCP server in `~/.pi/agent/mcp.json` (user-level) or `.pi/mcp.json` (project-level) under `mcpServers` — Pi 1.0.0's native MCP reads these directly; there is no bridge extension to install
- Subagents get native MCP via the `-e builtin:mcp` flag in `childArgsBase()` (see `extension/src/spawn-support.ts`), not via extension forwarding — a lingering `pi-mcp-adapter` would replace the built-in MCP and silently disable it, so `discoverInstalledExtensions` skips it (issue #959)
- For user-installed extensions outside MCP, `PI_ENSEMBLE_USER_EXTENSION=/abs/path` or `npm:<pkg>` is appended on top of the auto-forward list (independent of MCP)
- Add the tool name or pattern with verdict to `agents.json` under `agent.<role>.permission` using the native `mcp__<server>__<tool>` naming (e.g., `"mcp__postgres__query": "allow"`)
- `extension/src/permission-guard.ts` enforces at runtime in the **top-level session only** (interceptor on every tool call). Subagents run with `--no-extensions -e builtin:mcp`, so pi-rukas's own enforcement is not loaded inside them — the role's system prompt is the only thing keeping each subagent in its lane. Hard confinement comes from MCP server-side credentials or Pi's built-in checks, not pi-rukas.
- If you have [pi-permissions](https://github.com/randomm/pi-permissions) installed, it enforces interactively at the top-level session
- Run `bun run build` to regenerate role-specific prompts
- Set `PI_ENSEMBLE_DISABLE_EXTENSION_FORWARD=1` to opt out of auto-forwarding user-installed extensions (debugging only — disables identity headers in subagents; it does **not** disable native MCP, which rides on the `-e builtin:mcp` flag)

**Security caveat for MCP tools**: read-only guarantees must be enforced at the MCP server level. For database access, use DB credentials with restricted permissions. pi-permissions and pi-rukas's interceptor control who can call a tool, not what the tool can do.

### Major extension modules

Each module's responsibilities are documented in the jsdoc header of its source file. Run `ls extension/src/` to list modules; the names are self-documenting (`dispatch.ts`, `dispatch-deck.ts`, `lifecycle-events.ts`, `permission-guard.ts`, etc.). For non-trivial changes, open the file and read its header — that's the authoritative contract, and it evolves with the code. We deliberately don't maintain a parallel registry of "what does X own" here: such tables drift away from the implementation and create a second source of truth that's perpetually out of date.

## Commit conventions

Use [Conventional Commits](https://www.conventionalcommits.org/). Versioning
and CHANGELOG entries are automated by
[release-please](https://github.com/googleapis/release-please) on the `main`
branch — it reads commit messages and proposes version bumps.

Allowed types:

- `feat:` — new feature → **minor** bump
- `fix:` — bug fix → **patch** bump
- `refactor:` — internal restructure (no observable change) → patch
- `docs:` — documentation only → patch
- `test:` — test additions/changes → patch
- `chore:` — build, deps, tooling → patch
- `ci:` — CI/CD pipeline → patch
- `perf:` — performance work → patch

Append `BREAKING CHANGE: <description>` in the footer (or `!` after type, e.g.
`feat!:`) to trigger a **major** bump.

Useful scopes for this repo (optional but encouraged):

- `feat(work):` — change to the `/work` flow
- `feat(review):` — change to the six-pass review
- `feat(model):` — model resolution / picker
- `fix(spawn):` — spawn / child-process bugs
- `chore(deps):` — dependency bumps
- `docs(readme):` — README only

Examples:

```
feat(review): add per-lens retry on parse failure
fix(spawn): close stdin to prevent hang on macOS
chore(deps): bump @earendil-works/pi-coding-agent to <next release>
feat(work)!: replace dispatch_parallel max with PI_ENSEMBLE_MAX_PARALLEL env

BREAKING CHANGE: the hardcoded 10-slot limit is now configurable
                 via env var; default remains 10.
```

## Supply-chain hygiene

The extension's npm dependencies are guarded against zero-day supply-chain
attacks (the kind where a compromised maintainer publishes a malicious
version that's caught and yanked within hours).

- **`extension/bunfig.toml`** sets `minimumReleaseAge = 345600` (4 days).
  Bun refuses to install any package version published more recently. Requires
  bun ≥ 1.2.20.
- **Bun is the primary, reproducibility-guaranteed package manager** —
  `extension/bun.lock` is the sole committed lockfile and CI uses
  `bun install --frozen-lockfile`. **npm is a functional fallback** (the
  `install.sh` installer runs `npm install` when bun is absent) that gets the
  same embargo protection via `extension/.npmrc`'s `min-release-age=4` and
  `engine-strict=true`, but **no lockfile-pinned reproducibility**: with no
  committed `package-lock.json`, npm resolves its own unpinned dependency tree
  — bounded by the 4-day embargo, but not guaranteed to match the versions
  bun's `bun.lock` pins. The npm ≥ 11.10.0 engines floor in
  `extension/package.json` is what makes `min-release-age` enforceable on that
  fallback path.
- **Only npm-registry installs** — no `github:` or `git+` URLs in the
  dependency graph. Adding one would defeat the embargo (release-age and
  engines checks don't apply to direct git installs).

If you need a fresh release (a security patch <4 days old you've vetted
yourself), add the package name to `minimumReleaseAgeExcludes` in
`extension/bunfig.toml`. Keep the list small; review it on every Dependabot PR.

## Pi compatibility

pi-rukas depends on Pi's CLI flags, JSON event stream shape, and
`ExtensionAPI` surface. `extension/package.json` pins `@earendil-works/pi-coding-agent`
and `@earendil-works/pi-tui` (co-pinned, moved in lockstep) so CI's
`bun install --frozen-lockfile` stays reproducible — the pins are a
CI-reproducibility device, explicitly **non-normative**: they are NOT a
supported-version claim, and operators are free to run any Pi version they
like. The single maintained version claim is the "Last verified against pi
X.Y.Z" line in [docs/pi-compatibility.md](docs/pi-compatibility.md); the
drift gate `extension/smoke-tests/test-pi-version-drift.ts` cross-checks it
against the declared pins.

When updating the pin:

1. Read the Pi changelog: `gh api repos/badlogic/pi-mono/releases | jq -r '.[0:5][] | "\(.tag_name): \(.body[0:200])"'`.
2. Bump the pin in `extension/package.json` — relative example: `~0.XY.Z` → `~0.XY.(Z+1)`; bump `pi-coding-agent` and `pi-tui` together (lockstep).
3. Run the live smoke tests on the new version. Especially watch:
   - `agent_end.messages[].content[]` block types (we depend on `text`, `thinking`, `toolCall`).
   - Tool-call args field (we depend on `arguments`).
   - CLI flags: `--mode rpc`, `--no-extensions`, `--append-system-prompt`, `--session`, `--skill`, `--extension`, `--model`.
   - `--mode rpc` stdin protocol: `{type:"prompt"|"steer"|"abort"|"follow_up"|"get_state", …}` commands (load-bearing for `dispatch_steer` and the initial-prompt path).
   - Runtime value imports of the running Pi: `DefaultPackageManager`, `SettingsManager.inMemory` and `resolve()`'s `ResolvedResource` shape, which forward `settings.json` packages to children (`spawn-extension-forward.ts`). `test-discover-extensions.ts` exercises them offline against the pinned copy.
4. Update the "Last verified against pi X.Y.Z" line in docs/pi-compatibility.md (version + date) and the restating line in AGENTS.md § 4.
5. Open a PR with the bump + smoke-test evidence.

When Pi changes a shape we depend on (this has happened — `tool_use` →
`toolCall`), the offline smoke tests won't catch it. Run `bun run
smoke-tests/test-pi-shape-live.ts` ([#7](https://github.com/trail-openers/pi-rukas/issues/7))
after every Pi pin bump — it spawns a trivial PONG child and asserts
the load-bearing event shapes (`agent_end`, `message_end.message.role/usage`,
content-block `type`, assistant `model`) we depend on.

## Adding to the modular prompt layer

To add behaviour for *every* role: write a module under `modules/<category>/`,
add it to each `manifests/<role>.manifest`, run `bun run build`. Test by
spawning a single specialist and confirming the new doctrine appears in their
output.

To add behaviour for *one* role only: append a module reference to that
role's manifest only.

To add a new skill: drop a directory under `skill/<skill-name>/` with a
`SKILL.md` (frontmatter + body, Claude-Agent-Skills compatible). Re-run
`./install.sh` to symlink it into `~/.pi/agent/skills/`.

## Releases

Versioning is automated by release-please; see AGENTS.md §9 for the pre-1.0 bump model.

One piece of setup is required and is easy to lose: the repository secret **`RELEASE_PAT`**, a fine-grained PAT with `Contents: write` and `Pull requests: write` on this repo. `release-please-action` uses it via its `token:` input so the release PR carries a real identity.

Without it, release PRs are authored by `GITHUB_TOKEN` and GitHub's anti-recursion rule means `on: pull_request` workflows never fire — the runs are created with zero jobs and conclude `action_required`, so `gh pr checks` reports "no checks reported" and the release merges untested. That was the state of every release up to v0.12.25 (#337).

**If a release PR ever shows "no checks reported" again, the PAT has expired.** Regenerate it and update the secret; no code change is needed.

## Issue / PR etiquette

- One concern per PR. Small + reviewable beats Big Bang.
- Include the smoke-test output in PR descriptions when changing spawn /
  review / model code.
- Use `gh issue create` or the web UI. No template — just be specific about
  what you saw and what you expected.
- Found a security issue? Do not open a public issue or PR — report it
  privately via [SECURITY.md](SECURITY.md).

## License

By contributing you agree your contributions are licensed under Apache 2.0
(matches the project license).
