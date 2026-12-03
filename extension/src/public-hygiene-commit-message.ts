/**
 * public-hygiene-commit-message — the three readers that turn a commit's message
 * FLAGS into the text a publish scan checks (#1788, #2672 slice 2), split out of
 * `public-hygiene-verbs.ts` along the seam AGENTS.md §12 asks for: that module
 * decides WHETHER a command publishes, this one decides WHAT its message is.
 *
 * ## Three readers, one argv, no ordering trap
 *
 * A commit message reaches git in three shapes, and each is read by exactly one
 * function so the three cannot disagree about one spelling of one flag:
 *
 * - the bundled short clusters (`-am<msg>`, `-aF<file>`) — getopt parses these,
 *   and the grammar of a cluster lives in `public-hygiene-commit-flags.ts`;
 * - the message TEXT flags (`-m`, `--message`) in their separate, glued-long and
 *   glued-short spellings;
 * - the message FILE flags (`-F`, `--file`) in the same three spellings, each read
 *   through `readPublishFile` so the admissible-root rule, the size bound and the
 *   fail-closed unreadable refusal all run.
 *
 * Each reader looks only for its OWN word shapes and ignores every other word, so
 * a verb's operands contribute no text. That is load-bearing for the plumbing verb
 * that writes a commit object (`public-hygiene-plumbing.ts`): its `<tree>` and its
 * parent reference sit exactly where a reader with a looser word test would collect
 * prose, and a reader that collected them would scan an object id as the message and
 * never open the file `-F` named.
 *
 * ## One owner for both commit verbs
 *
 * `git commit` and the plumbing verb that builds the same object take the same
 * flags, and each verb reader claims its OWN verb word. The tables and readers are
 * therefore exported as ONE list ({@link COMMIT_FLAG_READERS}) that both verbs run
 * in the same order: a second copy of the grammar is how two verbs come to disagree
 * on what `-Fmsg.txt` means, and the disagreement that follows is a publish whose
 * contents nobody read.
 *
 * ## A word that opens with a file flag is not a cluster
 *
 * `F` is both a valueless switch a cluster may carry and the message-file option, so
 * the cluster reader steps aside for a word that OPENS with a file flag (`-Fmsg.txt`)
 * and the file reader below reads its operand. Read as a cluster the same word would
 * claim a message of `sg.txt`.
 */

import {
  REUSED_MESSAGE_REASON,
  STDIN_MESSAGE_REASON,
  commitCluster,
} from "./public-hygiene-commit-flags.ts";
import { readPublishFile } from "./public-hygiene-files.ts";
import { STDIN_TEXT_REASON, textFlagValue, valueAfter } from "./public-hygiene-operands.ts";
import type { PublishScan } from "./public-hygiene-types.ts";

/** git commit flags whose value is the message. */
const COMMIT_MESSAGE_FLAGS = new Set(["-m", "--message"]);
const COMMIT_MESSAGE_FILE_FLAGS = new Set(["-F", "--file"]);

/** The surface every text and problem of these readers is reported under. */
const LOCATION = "commit message";

/**
 * The three spellings a commit message reaches git in, as three readers of one
 * argv, in the order both commit verbs run them. See the module header.
 */
export const COMMIT_FLAG_READERS: readonly CommitFlagReader[] = [
  scanCommitMessageClusters,
  scanCommitMessageTextFlags,
  scanCommitMessageFileFlags,
];

/** One reader of one family of the commit message's flag spellings. */
export type CommitFlagReader = (argv: string[], cwd: string, scan: PublishScan) => void;

/**
 * The bundled short-flag clusters (`-am<msg>`, `-aF<file>`), read as getopt parses
 * them. A word that OPENS with a message-file flag (`-Fmsg.txt`) is not a cluster:
 * that letter is both a valueless switch a cluster may carry and the message-file
 * option, and git reads the leading letter as the option with `msg.txt` as its
 * operand - read as a cluster the same word would claim a message of `sg.txt`. The
 * cluster reader steps aside for it and the file reader below reads the operand.
 */
function scanCommitMessageClusters(argv: string[], cwd: string, scan: PublishScan): void {
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i] ?? "";
    const cluster = commitCluster(w);
    if (cluster === undefined || opensFileFlag(w)) continue;
    scan.textSurfaceNamed = true;
    // A cluster carrying a reuse letter (`-ac HEAD`, `-qc HEAD`, `-amc`) takes
    // its message from ANOTHER commit, so the tail is not prose and no text this
    // guard can read is in the command — the same refusal as a bare `-c`/`-C`,
    // asked BEFORE the file/text branches so a bundled `-amc` is never read as
    // a message of `c`.
    if (cluster.reuses === true) {
      scan.problems.push({ location: LOCATION, reason: REUSED_MESSAGE_REASON });
      continue;
    }
    // A bundled cluster (`-am`, `-qmx`, `-aF<file>`, `-F=x.md`) carries its
    // value in the rest of the word after the last `m`/`F`, or in the next word
    // when that tail is empty. Everything after the letter belongs to the VALUE
    // — with at most one `=` consumed as getopt's argument separator — which is
    // why `-amq SECRET` publishes `q SECRET` and `-F=x.md` opens `x.md`.
    if (cluster.kind === "commit message file") {
      const file = cluster.tail === "" ? (argv[i + 1] ?? "") : cluster.tail;
      if (cluster.tail === "") i++;
      if (file === "-") {
        scan.problems.push({ location: LOCATION, reason: STDIN_MESSAGE_REASON });
        continue;
      }
      const read = readPublishFile(file, cwd, LOCATION);
      if (read.problem) scan.problems.push(read.problem);
      else if (read.text !== undefined)
        scan.texts.push({ location: LOCATION, text: read.text, generic: true });
      continue;
    }
    if (cluster.tail !== "") {
      if (cluster.tail === "-") {
        scan.problems.push({ location: LOCATION, reason: STDIN_TEXT_REASON });
        continue;
      }
      scan.texts.push({ location: LOCATION, text: cluster.tail, generic: true });
      continue;
    }
    const next = argv[i + 1];
    if (next === "-") scan.problems.push({ location: LOCATION, reason: STDIN_TEXT_REASON });
    else if (next !== undefined) scan.texts.push({ location: LOCATION, text: next, generic: true });
    i++;
  }
}

/** The separate, glued-long and glued-short spellings of the message text flags. */
function scanCommitMessageTextFlags(argv: string[], _cwd: string, scan: PublishScan): void {
  for (let i = 0; i < argv.length; i++) {
    for (const flag of COMMIT_MESSAGE_FLAGS) {
      // Same reader as the gh text flags: `-msecret` carries the message in the
      // flag word, and reading the NEXT word instead scanned a one-word commit
      // message as nothing while the term sat in `-msecret` itself.
      const v = textFlagValue(argv, i, flag);
      if (v !== undefined) {
        scan.textSurfaceNamed = true;
        // `-m -` / `-m=-`: git reads the message from standard input, so the
        // literal `-` is no message at all and scanning it would be a pass.
        if (v.value === "-") scan.problems.push({ location: LOCATION, reason: STDIN_TEXT_REASON });
        else scan.texts.push({ location: LOCATION, text: v.value, generic: true });
        i += v.used;
      }
    }
  }
}

/**
 * The separate, glued-long (`--file=msg.txt`) and glued-short (`-Fmsg.txt`) spellings
 * of the message-file flags. The glued short form is the one the cluster grammar
 * misreads (see {@link scanCommitMessageClusters}), and a reader that recognised only
 * the separate and `=`-glued spellings left it claiming no text, no problem and no
 * named surface - the scan's fail-closed invariant could not fire for it either, and
 * the file's contents, which ARE the publish, went out unread.
 */
function scanCommitMessageFileFlags(argv: string[], cwd: string, scan: PublishScan): void {
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i] ?? "";
    for (const flag of COMMIT_MESSAGE_FILE_FLAGS) {
      if (!usesFileFlag(w, flag)) continue;
      scan.textSurfaceNamed = true;
      const v =
        w === flag
          ? valueAfter(argv, i)
          : { value: w.slice(flag.length).replace(/^=/, ""), used: 0 };
      if (!v) continue;
      const read = readPublishFile(v.value, cwd, LOCATION);
      if (read.problem) scan.problems.push(read.problem);
      else if (read.text !== undefined)
        scan.texts.push({ location: LOCATION, text: read.text, generic: true });
      i += v.used;
    }
  }
}

/**
 * Does `w` use the message-file `flag`, in any of its three spellings? A glued SHORT
 * form is recognised only when the word is longer than the flag (`-Fmsg.txt`, never
 * `-F` alone), and a glued LONG form only at its own `=` (`--file=msg.txt`, never a
 * longer flag that merely starts with this one).
 */
function usesFileFlag(w: string, flag: string): boolean {
  if (w === flag) return true;
  if (flag.length > 2) return w.startsWith(`${flag}=`);
  return w.startsWith(flag) && w.length > flag.length;
}

/** Does `w` open with a message-file flag, in any spelling? */
function opensFileFlag(w: string): boolean {
  for (const flag of COMMIT_MESSAGE_FILE_FLAGS) {
    if (usesFileFlag(w, flag)) return true;
  }
  return false;
}
