/** Option grammar shared by the search command argument readers. */

export type ValueKind = "none" | "required" | "optional";

const VALUE_OPTIONS: Record<string, ReadonlySet<string>> = {
  grep: new Set([
    "-e",
    "-f",
    "-m",
    "-A",
    "-B",
    "-C",
    "-D",
    "-d",
    "--regexp",
    "--file",
    "--max-count",
    "--after-context",
    "--before-context",
    "--context",
    "--directories",
    "--devices",
    "--binary-files",
    "--include",
    "--exclude",
    "--exclude-dir",
    "--label",
  ]),
  rg: new Set([
    "-e",
    "-f",
    "-m",
    "-A",
    "-B",
    "-C",
    "-g",
    "-t",
    "-T",
    "-j",
    "-M",
    "-r",
    "--regexp",
    "--file",
    "--max-count",
    "--after-context",
    "--before-context",
    "--context",
    "--glob",
    "--type",
    "--type-not",
    "--threads",
    "--max-columns",
    "--max-filesize",
    "--ignore-file",
    "--replace",
    "--max-depth",
    "--path-separator",
  ]),
  ag: new Set(["-e", "-f", "-m", "-A", "-B", "-C", "-G", "--file-search-parser"]),
  ack: new Set(["-e", "-f", "-m", "-A", "-B", "-C", "-G", "--sort"]),
  sift: new Set(["-e", "-f", "-m", "-A", "-B", "-C"]),
  tree: new Set(["-L", "-P", "-I", "--match", "--charset", "--timefmt"]),
  du: new Set([
    "-d",
    "--max-depth",
    "--exclude",
    "--exclude-from",
    "--block-size",
    "-B",
    "--threshold",
  ]),
  ls: new Set([
    "-I",
    "--hide",
    "--ignore",
    "--time-style",
    "--sort",
    "--format",
    "--quoting-style",
    "--block-size",
  ]),
};

const OPTIONAL_VALUE_OPTIONS: Record<string, ReadonlySet<string>> = {
  grep: new Set(["--color", "--colour"]),
  rg: new Set(["--color", "--colour"]),
  du: new Set(["--time"]),
};

export const SHORT_VALUE: Record<string, string> = {
  grep: "efmABCDd",
  rg: "efmABCgtTjMr",
  ag: "efmABCG",
  ack: "efmABCG",
  sift: "efmABC",
  tree: "LPI",
  du: "dB",
  ls: "I",
};

export const SHORT_FLAGS: Record<string, string> = {
  grep: "aAiInNoOpPqsSqwWxXzZblLUFE GHrR".replace(/ /g, ""),
  rg: "aAiInNoOpPqsSqwWxXzZblLUFE GH0z".replace(/ /g, ""),
  ag: "aAiInNoOpPqsSqwWxXzZblLUFE G H".replace(/ /g, ""),
  ack: "aAiInNoOpPqsSqwWxXzZblLUFE G H".replace(/ /g, ""),
  sift: "aAiInNoOpPqsSqwWxXzZblLUFE G H".replace(/ /g, ""),
  tree: "aAbBcCdDeEfFgGiIlLnNoOpPqrRsStTuUxX",
  du: "aAcDhHLsxD",
  ls: "aAbBcCdDfFgGhHjKlLmMnNopPqrRsStTuUvVxX1",
};

const LONG_FLAGS: Record<string, ReadonlySet<string>> = {
  grep: new Set([
    "--recursive",
    "--ignore-case",
    "--line-number",
    "--with-filename",
    "--no-filename",
    "--quiet",
    "--silent",
    "--no-messages",
    "--files-with-matches",
    "--files-without-match",
    "--only-matching",
    "--word-regexp",
    "--line-regexp",
    "--null",
    "--null-data",
    "--text",
    "--binary",
    "--unicode",
    "--perl-regexp",
    "--extended-regexp",
    "--fixed-strings",
    "--basic-regexp",
    "--heading",
    "--no-heading",
    "--group-separator",
    "--no-group-separator",
    "--color",
    "--colour",
  ]),
  rg: new Set([
    "--follow",
    "--hidden",
    "--no-ignore",
    "--ignore-case",
    "--line-number",
    "--with-filename",
    "--no-filename",
    "--quiet",
    "--silent",
    "--files-with-matches",
    "--files-without-match",
    "--only-matching",
    "--word-regexp",
    "--line-regexp",
    "--null",
    "--null-data",
    "--text",
    "--binary",
    "--unicode",
    "--perl-regexp",
    "--extended-regexp",
    "--fixed-strings",
    "--smart-case",
    "--no-messages",
    "--heading",
    "--no-heading",
    "--color",
    "--colour",
    "--files",
    "--stats",
    "--count",
    "--count-matches",
    "--json",
    "--vimgrep",
  ]),
  ag: setLike([
    "--recursive",
    "--follow",
    "--hidden",
    "--ignore-case",
    "--line-number",
    "--files-with-matches",
    "--files-without-match",
    "--only-matching",
    "--word-regexp",
    "--line-regexp",
    "--null",
    "--text",
    "--literal",
    "--fixed-strings",
  ]),
  ack: setLike([
    "--recursive",
    "--follow",
    "--hidden",
    "--ignore-case",
    "--line-number",
    "--files-with-matches",
    "--files-without-match",
    "--only-matching",
    "--word-regexp",
    "--line-regexp",
    "--null",
    "--text",
    "--literal",
    "--fixed-strings",
  ]),
  sift: setLike([
    "--recursive",
    "--follow",
    "--hidden",
    "--ignore-case",
    "--line-number",
    "--files-with-matches",
    "--files-without-match",
    "--only-matching",
    "--word-regexp",
    "--line-regexp",
    "--null",
    "--text",
  ]),
  tree: setLike([
    "--prune",
    "--dirsfirst",
    "--dirs-first",
    "--noreport",
    "--no-report",
    "--fromfile",
    "--ignore-case",
    "--infodescribe",
    "--si",
    "--version",
    "--help",
  ]),
  du: setLike([
    "--summarize",
    "--all",
    "--human-readable",
    "--si",
    "--apparent-size",
    "--count-links",
    "--dereference-args",
    "--dereference",
    "--one-file-system",
    "--total",
    "--separate-dirs",
    "--inodes",
    "--bytes",
    "--kilobytes",
    "--megabytes",
    "--helps",
  ]),
  ls: setLike([
    "--recursive",
    "--all",
    "--almost-all",
    "--escape",
    "--directory",
    "--dired",
    "--author",
    "--human-readable",
    "--si",
    "--dereference",
    "--dereference-command-line",
    "--dereference-command-line-symlink",
    "--hide-control-chars",
    "--literal",
    "--quote-name",
    "--indicator-style",
    "--classify",
    "--color",
    "--colour",
    "--tabsize",
    "--zero",
    "--help",
    "--version",
  ]),
};

function setLike(values: string[]): ReadonlySet<string> {
  return new Set(values);
}

function longOptions(name: string): Map<string, ValueKind> {
  const out = new Map<string, ValueKind>();
  for (const option of VALUE_OPTIONS[name] ?? []) {
    if (option.startsWith("--")) out.set(option, "required");
  }
  for (const option of OPTIONAL_VALUE_OPTIONS[name] ?? []) out.set(option, "optional");
  for (const option of LONG_FLAGS[name] ?? []) {
    if (!out.has(option)) out.set(option, "none");
  }
  return out;
}

/** Resolve an exact or unique-abbreviated long option, including its attached value. */
export function resolveLong(
  name: string,
  text: string,
): { option: string; kind: ValueKind; attached?: string } | undefined {
  const equal = text.indexOf("=");
  const spelling = equal < 0 ? text : text.slice(0, equal);
  const attached = equal < 0 ? undefined : text.slice(equal + 1);
  const options = longOptions(name);
  if (options.has(spelling)) {
    return { option: spelling, kind: options.get(spelling) ?? "none", attached };
  }
  const matches = [...options.keys()].filter((option) => option.startsWith(spelling));
  if (matches.length !== 1) return undefined;
  const option = matches[0];
  return option === undefined
    ? undefined
    : { option, kind: options.get(option) ?? "none", attached };
}
