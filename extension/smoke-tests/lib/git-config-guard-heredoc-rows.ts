import type { AllowRow, RefuseRow } from "./git-config-guard-tables.ts";

export const HEREDOC_FAIL_CLOSED: RefuseRow[] = [
  {
    label: "an unterminated quoted heredoc does not lex",
    command: "cat > f <<'EOF'\nbody without a delimiter",
    cwd: "main",
  },
  {
    label: "a heredoc with no body line does not lex",
    command: "cat > f <<'EOF'",
    cwd: "main",
  },
  {
    label: "an early delimiter leaves an unreadable command tail",
    command: "cat > f <<'EOF'\nintro\nEOF\n'",
    cwd: "main",
  },
  {
    label: "an unquoted heredoc with an unclosed backtick does not lex",
    command: "cat > f <<EOF\nodd ` tick\nEOF",
    cwd: "main",
  },
];

// A quoted delimiter makes the body data to the git-call reader, even when its
// contents would not lex as a command. One unmatched backtick is the minimal
// reproduction; braces and double colons are inert too.
const MINIMAL_QUOTED_HEREDOC = "cat > f <<'EOF'\na ` b\nEOF";
const QUOTED_HEREDOC =
  "cat > f <<'EOF'\n`classname::name` {file} `tests/test_x.py::TestClass::test_y` `\nEOF";

export const HEREDOC_REFUSED: RefuseRow[] = [
  {
    label: "a real config write beside an inert quoted heredoc",
    command: `git config user.name j && ${QUOTED_HEREDOC}`,
    cwd: "main",
  },
  {
    label: "a git config write in an unquoted heredoc body",
    command: "cat > f <<EOF\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a substitution in an unquoted heredoc body",
    command: "cat > f <<EOF\n`git config user.name j`\nEOF",
    cwd: "main",
  },
  {
    label: "a git config write in a quoted shell stdin script",
    command: "bash <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a dynamic shell head cannot hide a quoted stdin write",
    command: "$(echo bash) <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "options after a shell operand cannot hide a stdin write",
    command: "bash -s foo -c <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "eval can pass a quoted heredoc to a shell stdin script",
    command: "eval bash <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "nested eval cannot hide a quoted shell stdin write",
    command: "eval 'eval bash' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a real config write after an early heredoc delimiter",
    command: "cat > f <<'EOF'\nintro\nEOF\ngit config user.name j",
    cwd: "main",
  },
  {
    label: "a subshell shell reads a quoted heredoc stdin script",
    command: "(bash) <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "an xargs replacement executes a quoted heredoc as shell input",
    command: "xargs -I % bash -c '%' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "an xargs plain replacement executes a quoted heredoc as shell input",
    command: "xargs -I q bash -c 'q' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a shell without a command string reads quoted stdin",
    command: "bash -c <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "an escaped-space delimiter leaves a following config write",
    command: "cat > f <<E\\ OF\nE OF\ngit config user.name j\nE",
    cwd: "main",
  },
  {
    label: "a brace group shell reads a quoted heredoc stdin script",
    command: "{ bash; } <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "an if compound shell reads a quoted heredoc stdin script",
    command: "if bash; then cat; fi <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a loop compound shell reads a quoted heredoc stdin script",
    command: "for x in a; do bash; done <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a later heredoc replaces a here-string for a shell",
    command: "bash <<< 'x' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a nested shell reads a quoted heredoc stdin script",
    command: "bash -c 'bash' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
];

export const HEREDOC_ALLOWED: AllowRow[] = [
  {
    label: "the minimal one-backtick quoted heredoc is inert data",
    command: MINIMAL_QUOTED_HEREDOC,
    cwd: "main",
  },
  {
    label: "paired backticks are not the trigger",
    command: "cat > f <<'EOF'\n`paired`\nEOF",
    cwd: "main",
  },
  {
    label: "a quoted heredoc body with an odd backtick is inert data",
    command: QUOTED_HEREDOC,
    cwd: "main",
  },
  {
    label: "a quoted heredoc body containing git config text is data",
    command: "cat > f <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a quoted heredoc body containing an apostrophe is data",
    command: "cat > f <<'EOF'\nthe child's file\nEOF",
    cwd: "main",
  },
  {
    label: "a quoted heredoc behind bash -c is unused stdin data",
    command: "bash -c 'echo ok' <<'EOF'\na ` b\nEOF",
    cwd: "main",
  },
  {
    label: "a quoted heredoc behind bash -o and -c is unused stdin data",
    command: "bash -o posix -c 'echo ok' <<'EOF'\na ` b\nEOF",
    cwd: "main",
  },
  {
    label: "eval echo does not execute its heredoc as a shell program",
    command: "eval 'echo ok' <<'EOF'\na ` b\nEOF",
    cwd: "main",
  },
  {
    label: "a shell script file does not consume its heredoc as a program",
    command: "bash script.sh <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a shell command string leaves its heredoc unused",
    command: "bash -c 'true' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "an escaped-space delimiter closes on the full word",
    command: "cat > f <<E\\ OF\nodd ` tick\nE OF",
    cwd: "main",
  },
  {
    label: "an ANSI-C quoted delimiter is quoted too",
    command: "cat > f <<$'EOF'\nodd ` tick\nEOF",
    cwd: "main",
  },
  {
    label: "a brace group without a shell leaves its heredoc inert",
    command: "{ cat; } <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a here-string word does not make cat a shell",
    command: "cat <<< 'bash' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a here-string does not expose an odd backtick to the reader",
    command: "cat <<< 'bash' <<'EOF'\na ` b\nEOF",
    cwd: "main",
  },
  {
    label: "a nested here-string leaves the outer heredoc unused",
    command: "bash -c 'cat <<< bash' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a nested shell here-string leaves the outer heredoc unused",
    command: "bash -c 'bash <<< x' <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
];
