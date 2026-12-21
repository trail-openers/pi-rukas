/**
 * #2390 — word-level classification for the command-word predicate.
 *
 * Cut from `merge-command-word.ts` along the seam #1417 drew for the classifier
 * (`merge-trigger.ts` decides *whether* to read, `merge-lex-views.ts` holds the
 * patterns, `merge-size.ts` the bound): this module answers the per-word questions
 * — what a word keys to, whether it names a program or data, whether one word
 * denies a command — and the predicate in `merge-command-word.ts` keeps the walk
 * that decides whether a command is excused. The two files together stay under the
 * size limit (§12), and each holds one kind of reasoning.
 *
 * Nothing here walks a command line: every function takes ONE word (or one raw
 * command for the shape tests) and answers one question, so a change to the word
 * rules cannot move the walk and vice versa.
 */

import { CODE_SUFFIXES, DENIED_WORDS, FORGE_CLIS } from "./merge-command-words.ts";

/**
 * Whether the #2390 command-word exemption is on (#2390 R7).
 *
 * It lives beside the other word-level questions the classifier asks, so the
 * predicate (`merge-command-word.ts`) and the `timeout` wrapper
 * (`unwrapMergeTimeout`, called from `merge-allowlist.ts`) consult ONE reader:
 * both halves are #2390 changes, and the switch's promise is that `"0"` restores
 * the pre-#2390 classifier byte for byte, so BOTH must step aside for it. Read at
 * CALL time — the merge smoke files pin both arms in one bun process, and a
 * load-time read would let one file's pin decide the arm for the next.
 */
export function commandWordExemptionEnabled(): boolean {
  return process.env.PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD !== "0";
}

/**
 * An interpreter or shell asked to EVALUATE a string rather than run a file
 * (`node eval …`, `deno eval …`, `irb -e …`). A leading dash never reaches here:
 * `-e` and `--eval` are read as code-taking flags in `deniedWord`, so this is the
 * bare-verb form the argv of those CLIs takes. The separator before the word is a
 * true word separator, not merely a non-word character: a word that merely
 * CONTAINS `eval` (`--evaluate`, `evaluator`, `retrieval`) is a NAME, and holding
 * those is the over-refusal #2390 exists to remove.
 */
export const EVAL_WORD = /(?:^|[^\S\n]|[-_=/:.,([{}<])eval(?![a-z0-9_])/i;

/**
 * A word that merely BEGINS with a forge CLI name (`hubcli mr merge 4`): the
 * trigger's `FORGE_WORD` matches `hub` inside such a name, because its word
 * boundary looks at the character BEFORE the word, not after it. The command-word
 * rule holds whatever the trigger could have read — it never excuses a command the
 * guard holds today — so these names are refused on their prefix, and only the
 * exact CLI word (`hub`, `gh`, `glab`) is compared elsewhere.
 */
const FORGE_PREFIX = /^(?:gh|glab|hub)[a-z0-9_.-]+$/i;

/**
 * The last dotted suffix of a word, lowercase, or `""` when it carries none — the
 * shape `wordKey` strips, so a suffix that is not a code extension cannot turn a
 * denied word into a name.
 */
const LAST_SUFFIX = /\.([a-z0-9]+)$/i;

/**
 * A flag whose ARGUMENT is code, recognised at the START of a word so a payload
 * GLUED to the flag letter is still read as one. Three shapes:
 *
 *   - a SHORT cluster whose letters hold a code letter (`c`, `e`, `p`, `E`, `r`:
 *     `-c`, `-E`, `-lc`, `-ce`, `-Eux`) followed by anything — the payload itself
 *     (`-e'system("gh pr merge 1")'`, `-c"gh pr merge 17"`, `-r"system(…)"`), which
 *     is what perl, ruby, python and php accept;
 *   - a LONG code option (`--eval`, `--command`, `--print`, `--exec`, `--run`,
 *     `--expression`, `--code`, `--cmd`) ended by the word, by `=`, or by a glued
 *     payload (`--eval="require(…)"`);
 *   - a bare `-`, which reads the program from stdin.
 *
 * Anchoring to the whole word was the hole: the lexer gives ONE word for a glued
 * payload, so `-esystem('gh pr merge 1')` matched no flag, the segment paired
 * nothing, and `echo ok perl -e"system('gh pr merge 1')"` was excused.
 *
 * Both halves are CASE-INSENSITIVE, as every other word test in this classifier
 * is: bash hands the letters to the program as typed, so `bash -E gh pr merge 1`
 * and `bash -e …` are the same run to the interpreter. A case-sensitive pattern
 * read the uppercase one as an unknown option and excused the command.
 *
 * The letters are a LETTER CLASS, not an option table, and the guard owns no
 * tool's option set: what the pair rule below does with the answer is hold a
 * segment that also names a shell or interpreter, so `grep -c f`, `vipune add -c
 * merge` and `vipune add --eval=merge` — a glued flag in another tool's own
 * arguments, with no program named that could read a payload — pair nothing and
 * stay released.
 *
 * This is the ONE code-flag predicate the guard owns. The predicate reads the
 * pair per word, and `merge-trigger.ts` asks the same question of its code view
 * through `isCodeTakingFlag` — a second literal there is a second rule that can
 * drift from this one (that module must not import the exemption MODULE, which
 * would cycle through the classifier, but this word-level helper is its home).
 *
 * A LONG flag is matched literally, never as a cluster: `--no-hybrid`, `--merge`
 * and `--force-with-lease` are flags, not `-` + `n` + `o-hybrid`; reading them as
 * clusters held `vipune add "…" --no-hybrid`, a reported false hold.
 */
const CODE_LETTERS = "cepr";
const CODE_LONG_NAMES = "eval|command|print|exec|execute|run|expression|code|cmd";
const CODE_FLAG_SHORT_RE = new RegExp(`^-[a-z]*[${CODE_LETTERS}][a-z0-9]*`, "i");
const CODE_FLAG_LONG_RE = new RegExp(`^--(?:${CODE_LONG_NAMES})(?:[=]|$)`, "i");

/**
 * The same LONG code-option names asked as a NAME rather than a prefix, so
 * `--cmd` and `--exec` both read as a flag carrying code while `--no-hybrid` and
 * `--evaluate` do not. One list with `CODE_FLAG_LONG_RE`, so the two forms cannot
 * drift apart.
 */
const CODE_LONG_NAME_RE = new RegExp(`^--(?:${CODE_LONG_NAMES})$`, "i");

/**
 * Whether one word is a code-taking flag whose payload is GLUED into the SAME word
 * — `-e"system('gh pr merge 1')"`, `-c"gh pr merge 17"`, `--eval="require(…)"`, or
 * the bare `-` that reads the program from stdin. That single word IS the code the
 * guard never opened, which is what makes it payload-shaped.
 *
 * A flag standing alone (`-c`, `--eval`, `--cmd`) is NOT: its argument is the next
 * word, which may be ordinary prose (`vipune add -c merge`, `vipune add --eval
 * merge`), and reading a spaced flag as a payload holds every command that carries
 * such a switch anywhere — the over-refusal #2390 exists to remove.
 */
export function isGluedCodeFlag(w: string): boolean {
  if (w === "-") return true; // `python3 - <<EOF`, `node -`: the program from stdin
  const eq = w.indexOf("=");
  if (eq > 0) return isCodeTakingFlag(w) && w.slice(eq + 1) !== "";
  if (w.startsWith("--")) return false; // a spaced long option carries no payload here
  return CODE_FLAG_SHORT_RE.test(w) && w.replace(/^-[a-zA-Z]+/, "") !== "";
}

/**
 * Whether one word is a flag whose argument is code (see the block above). The
 * whole word is tested, and the bare `eval` verb (`deno eval CODE`, `node eval
 * CODE`) counts as one too: it is the bare-verb form of the same run. The
 * separator before that verb is a true word separator, not merely a non-word
 * character — a word that merely CONTAINS `eval` (`--evaluate`, `evaluator`,
 * `retrieval`) is a NAME, and holding those is the over-refusal #2390 exists to
 * remove.
 */
export function isCodeTakingFlag(w: string): boolean {
  if (w === "-") return true; // `python3 - <<EOF`, `node -`: the program from stdin
  if (CODE_FLAG_SHORT_RE.test(w) || CODE_FLAG_LONG_RE.test(w)) return true;
  return w !== "-" && EVAL_WORD.test(w);
}

/**
 * Whether one word is a LONG option whose NAME says its argument is code
 * (`--cmd`, `--command`, `--eval`, `--exec`, `--execute`, `--print`, `--run`,
 * `--expression`, `--code`), or that name with a payload glued after `=`.
 *
 * The name is matched exactly, never as a prefix: `--no-hybrid`, `--merge` and
 * `--evaluate` are not code options and holding them is the over-refusal #2390
 * exists to remove. `isCodeTakingFlag` reads the same names as a PREFIX because it
 * must see a payload glued straight onto the option; this is the form the
 * argument-position rule asks, where the payload is the word AFTER the flag and
 * the flag itself must stand alone.
 */
export function isLongCodeFlagName(w: string): boolean {
  return CODE_LONG_NAME_RE.test(w) || CODE_FLAG_LONG_RE.test(w);
}

/**
 * The bare (extension-free, `/`-free) spelling of the deny sets, as a word
 * matcher. `deniedText` compares `DENIED_WORDS` / `FORGE_CLIS` on the lowered
 * word; this is the same comparison expressed once, so the deny question is
 * asked of one matcher rather than a second copy of the names.
 */
const DENIED_BARE = new RegExp(
  `^(?:${[...DENIED_WORDS, ...FORGE_CLIS]
    .filter((w) => !w.includes("/") && !w.includes("\\"))
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|")})$`,
  "i",
);

/**
 * The comparison key for one word: lowercase, with the dotted extension of each
 * `/`-separated segment stripped. Its ONE job is to let a SCRIPT FILE run stay
 * exempt while the interpreter's own bare name is denied: `scripts/order.py` keys
 * to `scripts/order`, which no deny rule names, while `python3` has no extension
 * to strip and is therefore denied. `bun run smoke-tests/test-merge-guard.ts`
 * keys its last segment to `smoke-tests/test-merge-guard` — a name, not a word on
 * the list — which is the case the trigger used to hold (#2390 R2 moves it out of
 * the must-HOLD table).
 *
 * It is deliberately narrow, because a key is how a deny rule gets dodged:
 * `evil.py` must still key to the denied `evil`, and a name may not be rebuilt
 * into something else by dropping a suffix that is not an extension. So only the
 * FINAL dotted suffix of each segment is removed, and the bare word is compared
 * separately in `deniedWord` (which is what catches `bun.py` — its key is `bun`,
 * which would excuse it, but its text is not a denied word and its key is).
 */
export function wordKey(w: string): string {
  return w
    .toLowerCase()
    .split("/")
    .map((part) => part.replace(/\.[a-z0-9]+$/g, ""))
    .join("/");
}

/**
 * The comparison key for the FINAL `/`-separated segment of a word — what bash
 * would exec when the command is named by path. Lowercase, with that segment's
 * dotted extension stripped, exactly as `wordKey` treats one segment.
 *
 * `wordKey` deliberately KEEPS the path (`extension/src/forge-merge.ts` keys to
 * `extension/src/forge-merge`, a name and not a command), and that is exactly why a
 * path can hide a denied word from it: `dir/gh` and `bin/gh` key to `dir/gh` and
 * `bin/gh`, which name nothing, while bash execs `gh`. The deny rules compare this
 * key as well as the whole word, so a PATH-QUALIFIED denied command is denied and
 * an ordinary path-shaped ARGUMENT stays a name. The relative-form paths (`./gh`,
 * `~/bin/glab`) are caught by `wordKey`'s last segment; the bare-directory forms
 * (`dir/gh`, `bin/curl`) are caught only here — deleting this rule releases them,
 * which is the mutant the differential catches.
 */
const basenameKey = (w: string): string => {
  const parts = w.toLowerCase().split("/");
  return (parts[parts.length - 1] ?? "").replace(/\.[a-z0-9]+$/g, "");
};

/**
 * Whether one word denies the command however it is spelled. The bare word, its
 * extension-stripped key AND its path basename, plus two shapes the stripping must
 * not launder: a word whose final suffix is not a code extension (`ghcli`,
 * `curl.exe`) and a denied word glued to a flag letter (`-xargs`).
 */
export function deniedText(w: string): boolean {
  if (DENIED_BARE.test(w)) return true; // `gh`, `curl`, `xargs`, … in any case
  const lower = w.toLowerCase();
  if (FORGE_CLIS.has(lower)) return true;
  if (FORGE_PREFIX.test(lower)) return true; // `hubcli`, `ghcli`, `glabx`
  // The path-qualified denied command — `/usr/bin/gh`, `./gh`, `dir/gh`, `bin/curl`,
  // `~/bin/glab` — is denied on what bash would EXEC. `wordKey` keeps the path, so
  // `dir/gh` keys to a name no list owns; the basename is the only form that is the
  // forge CLI. An ordinary path-shaped ARGUMENT (`extension/src/forge-merge.ts`)
  // basenames to `forge-merge`, which no list names, and stays excused.
  if (basenameKey(w) !== lower) {
    const base = basenameKey(w);
    if (DENIED_WORDS.has(base) || FORGE_CLIS.has(base) || FORGE_PREFIX.test(base)) return true;
  }
  const key = wordKey(w);
  if (DENIED_WORDS.has(lower) || DENIED_WORDS.has(key)) return true;
  if (FORGE_CLIS.has(key)) return true;
  // A final suffix that is not a known data extension may not be stripped away to
  // excuse a denied word (`ghcli`, `curl.exe`), and a denied word glued to a flag
  // letter is still that word (`-xargs`).
  const suffix = LAST_SUFFIX.exec(lower)?.[1];
  if (suffix !== undefined && !CODE_SUFFIXES.has(suffix) && DENIED_WORDS.has(key)) return true;
  const glued = /^-[a-zA-Z]+$/.test(lower) ? lower.slice(1) : undefined;
  return glued !== undefined && DENIED_WORDS.has(glued);
}

/**
 * A `git` helper or alias body: `!` is how git hands the rest of the word to a
 * shell (`git! merge`, an alias defined as `!gh pr merge`), so a command text that
 * carries it outside a word is not a command line bash would run literally.
 */
export const GIT_HELPER = /(?:^|[^a-zA-Z0-9_])!/;

/** A `VAR=value` prefix — one `unwrap` drops without judging (check 3). */
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A redirection or fd duplication, including `<<<` and `<(` (check 3). */
export const REDIRECT_WORD = /^(?:\d*[<>]|&>)/;

/**
 * A command word named by PATH: absolute, `.`/`..`-relative, or home-relative.
 * A `.`-prefixed NAME (`..merge-notes.md`, `a.b.sh`) is not a path, so the
 * `.`-relative forms require a separator after the dots.
 */
export const PATH_HEAD = /^(?:\/|\.\.?\/|~)/;

/**
 * Whether the raw text holds an arithmetic expansion `$((`.
 *
 * `simpleCommands` treats `$(` as the start of a command substitution and knows
 * nothing about the arithmetic form, so `vipune add $((1+1)) merge` reaches the
 * predicate as the words `vipune add`, `1+1`, `merge` — three segments where bash
 * runs ONE command. A segment the lexer invented would be judged on its own, and a
 * merge-bearing first segment would be excused on words the command never carried.
 * An arithmetic expansion computes a number and runs nothing, so the command is NOT
 * refused for it; it is simply not excusable on words, and the rule refuses to read
 * text whose segmentation it cannot trust. (#2390 keeps `vipune add $((1+1)) merge`
 * on today's path, where the merge-word trigger and the fallback hold it — the same
 * answer as base.)
 */
export const ARITHMETIC = /\$\(\(/;

/**
 * A command word given with quotes, an escape or an expansion in the RAW text:
 * `"vipune" add merge`, `\vipune add merge`, `$GH add merge`. `simpleCommands`
 * performs bash's quote removal, so a test on the words it returns cannot see that
 * the word was quoted — and R5 says a command word that is quoted, escaped or
 * expanded is not literally readable and holds the command, exactly as
 * `hasComplexCommandWord` does for the trigger. This reads the RAW text the way that
 * rule does (a per-segment head, before `unwrap`, so a `VAR=` prefix is skipped the
 * same way) and is the rule that keeps `"vipune" add merge` held.
 */
const COMPLEX_HEAD = /^[^\s]*[$`'"\\]/;
export function hasQuotedCommandWord(command: string): boolean {
  for (const seg of command.split(/[;|&\n()]/)) {
    const words = seg
      .trim()
      .split(/\s+/)
      .filter((w) => w !== "");
    const head = words.find((w) => !/^[A-Za-z_]\w*=/.test(w));
    if (head !== undefined && COMPLEX_HEAD.test(head)) return true;
  }
  return false;
}

/**
 * The raw-text half of the readability check: what `simpleCommands` cannot be
 * relied on to reveal. It performs bash's quote removal and opens each `$(…)`/
 * backtick body as its own command, so it reports substitutions but strips quotes
 * and escapes rather than reporting them. This pass reads the raw text the way bash
 * tokenises it and refuses what a readable word cannot be built from:
 *
 *   - a backslash outside single quotes — `bash\ -c\ gh` re-assembles into one
 *     word, and `\$` hides an expansion from the tests below;
 *   - a `$` or a backtick outside single quotes — both expand. Inside single
 *     quotes they are literal to bash, so `vipune add 'gh pr merge 1'` is exactly
 *     as inert as the same words unquoted;
 *   - any `$`/backtick inside double quotes — a double-quoted body still expands;
 *   - a brace group (`{ …; }`) or a comment (`# …`) outside quotes — bash reads
 *     them as structure, not words, so `ls f # merge notes` is held and
 *     `ls f 'merge notes'` is not;
 *   - a quote that no closing quote closes ON THAT LINE — the text is not a
 *     command bash would run. Quote state is per line, because bash closes a quote
 *     at a newline: an apostrophe in a here-doc body (`cat > f <<'EOF'` with
 *     `don't`) opens no quote on the lines that follow, and a whole-string scan
 *     would call every such command unreadable. A BALANCED quote on a line
 *     (`vipune add "the merge guard"`) is bash's ordinary quoting and is not a
 *     hold — that is the reported false hold this issue exists to remove.
 *
 * A quoted word is refused only for what a quote can hide, never for being
 * quoted: holding `vipune add "… gh pr merge 12 …"` for its quotes would be the
 * exact false hold this issue exists to remove. The trigger's
 * `expansion-command-word` rule, which fires first, keeps refusing a quote in
 * COMMAND position (`"vipune" add merge`), so the two rules agree.
 */
export function unreadableShape(command: string): boolean {
  // Per line: bash ends a quote at a newline, so a `'` in a here-doc body is
  // literal text and opens nothing (see the doc above).
  for (const line of command.split("\n")) {
    let quote: "'" | '"' | undefined;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i] as string;
      if (quote === "'") {
        if (ch === "'") quote = undefined;
        continue;
      }
      if (quote === '"') {
        if (ch === '"') quote = undefined;
        continue;
      }
      if (ch === "\\") return true;
      if (ch === "'" || ch === '"') {
        quote = ch;
        continue;
      }
      if (ch === "$" || ch === "`" || ch === "#" || ch === "{" || ch === "}") return true;
    }
    if (quote !== undefined) return true; // a quote nothing closed on this line
  }
  return false;
}

/**
 * The command line a leading `timeout [options] DURATION` wraps, or undefined
 * when there is none. The two valued options are listed rather than skipped
 * blindly: a `-s`/`-k` whose VALUE looks like the command is not a command, and
 * guessing wrong there would classify a signal name as a merge.
 *
 * The option part enumerates `timeout`'s real options — the two valued ones
 * (`-s SIGNAL`, `-k DURATION`, in their glued forms too) and a fixed list of
 * GNU coreutils switches — and carries no catch-all. A `-[a-z]+` tail could
 * have swallowed a valued option it did not know about (`-v 30 …` would have
 * read `30` as the duration and wrapped what followed), which is exactly the
 * guess the paragraph above refuses to make. An option that is not on the list
 * simply does not match, so the command keeps today's verdict — the fail-closed
 * side.
 */
const TIMEOUT_FLAG =
  "(?:-s[ \\t]+\\S+|-k[ \\t]+\\S+|-s\\S+|-k\\S+|--signal=\\S+|--kill-after=\\S+|--foreground|--preserve-status|--verbose|--help|--version|-[^sSkK\\t \\n]+)";
const TIMEOUT_PREFIX = new RegExp(
  `^\\s*(?:g)?timeout(?:[ \\t]+${TIMEOUT_FLAG})*[ \\t]+\\d+(?:\\.\\d+)?[smhd]?[ \\t]+`,
);

/**
 * A bare `gh pr merge` / `glab mr merge` / `tehas-forge change merge` (with its
 * optional repo selector) — the only command shapes this wrapper is transparent
 * for. Anything else keeps today's verdict.
 */
const FORGE_MERGE_HEAD =
  /^(?:gh|glab)[ \t]+(?:-R[ \t]+\S+[ \t]+)?(?:pr|mr)[ \t]+merge(?:$|[ \t]\S*)|^tehas-forge[ \t]+(?:-R[ \t]+\S+[ \t]+)?change[ \t]+merge(?:$|[ \t]\S*)/;

/**
 * Whether the command begins with a leading `timeout [options] DURATION` and the
 * command that follows is a bare `gh pr merge` / `glab mr merge` /
 * `tehas-forge change merge` — the shape #2390 R11 reports, where the guard held
 * a sanctioned merge only because `timeout` stood where it required `gh` to
 * stand. `timeout` alone is admitted (not `env`, `nice` or `sudo`, whose verdicts
 * this issue leaves where they are): its duration and its two valued options are
 * the only words it contributes, so the wrapped command can be classified exactly
 * as if it stood alone.
 */
export function unwrapMergeTimeout(command: string): string | undefined {
  // The wrapper is part of the #2390 classifier change, and the operator docs
  // promise `PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD=0` restores the pre-#2390
  // classifier byte for byte. `timeout` was opaque to that classifier, so with
  // the switch off it is opaque again — read at call time, exactly as
  // `commandWordExemptionEnabled` reads its own value.
  if (!commandWordExemptionEnabled()) return undefined;
  if (/[$`|&;()\\]/.test(command)) return undefined; // a wrapped command bash builds, not one it runs literally
  const m = TIMEOUT_PREFIX.exec(command);
  if (m === null) return undefined;
  const rest = command.slice(m[0].length).trim();
  // Only a bare forge merge command is unwrapped. Anything else — a shell, a
  // substitution, a chain, the current-branch form with no number — keeps today's
  // verdict, so this cannot move a shape the issue did not name.
  return FORGE_MERGE_HEAD.test(rest) ? rest : undefined;
}
