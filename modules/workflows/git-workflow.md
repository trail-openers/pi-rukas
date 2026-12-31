# Git Workflow Standards

## SSH-Only Forge Access

- **ALWAYS use SSH protocol** for git remote URLs, on any forge:
  - GitHub: `git@github.com:user/repo.git`
  - GitLab: `git@gitlab.com:user/repo.git`
- **NEVER use HTTPS**: No `https://github.com` / `https://gitlab.com` URLs for git operations
- Use the forge CLI exclusively for forge interactions: `gh` on GitHub, `glab` on GitLab

## Branch Strategy

**Branch Naming Convention:**
- Features: `feature/issue-{NUMBER}-brief-description`
- Fixes: `fix/issue-{NUMBER}-brief-description`
- Docs: `docs/issue-{NUMBER}-brief-description`

**Branch Enforcement Rules:**
- ❌ NEVER allow commits to main/master branch
- ❌ NEVER allow pushes to main/master branch
- ✅ ALL work must be on feature branches
- ✅ Auto-switch to feature branch when main branch detected
- When creating a feature branch from a remote ref, pass `--no-track` or branch from the sha.

## Commit Standards

**Conventional Commits:**
- `feat`: new features
- `fix`: bug fixes
- `docs`: documentation changes
- `refactor`: code restructuring
- `test`: test additions/modifications
- `chore`: maintenance tasks
- `perf`: performance improvements
- `style`: formatting changes

**Commit Message Format:**
```
feat(auth): add user authentication

Detailed description if needed.
Link issue via `Closes #123` in the PR body.
```

- Use an **alphabetic subsystem scope** (e.g. `fix(spawn):`, `feat(work):`); use a bare type (e.g. `fix:`) only where no subsystem applies.
- NEVER put the issue number in the scope position — issue linkage flows through the PR body and the branch slug.

**Commit Frequency:**
- Commits every 2-3 logical changes
- Each commit must be atomic and testable
- Push to remote frequently to keep CI green
- NEVER accumulate hundreds of uncommitted changes

## Pre-Commit Requirements

- ❌ NEVER use `git commit --no-verify` or `-n`
- ❌ NEVER skip pre-commit hooks
- Fix ALL violations before committing

## Single-User Environment

This OpenCode setup uses ONE forge CLI user for all operations (the same `gh`/`glab` identity throughout):
- Same user creates PRs/MRs, reviews code, and merges
- PR/MR review and merge commands work normally (`gh pr review --approve` / `glab mr approve`)
- No approval "sync" delays
