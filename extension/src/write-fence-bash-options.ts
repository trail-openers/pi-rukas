/**
 * The options of each wrapper that take a SEPARATE value (`nice -n 5`, `timeout -s KILL`),
 * checked against each wrapper's own usage output. This table belongs to the WRITE fence's strip
 * alone: the deletion rule (#2200) does not consult it, because an option no row names (`strace -p`)
 * or one whose value the tool takes optionally (`watch -q [cycles]`, `env -S <split-string>`) makes
 * the skip count wrong exactly where a remover hides, and no table is complete enough to settle it —
 * so that side reads the raw words (see `judgedWords` in `write-fence-deletion-positions.ts`). A
 * boolean flag listed here still swallows the next word of a WRITE, which is why the rows below were
 * checked against the tools. Short namespace flags (`unshare -m`, `nsenter -p`) and tracing flags
 * (`strace -f`) are boolean: their `[=<file>]` form is attached and optional. Long options are listed
 * even where `=` is the usual spelling, since spaced `--class 3` is accepted too.
 */
export const VALUE_OPTIONS: Record<string, readonly string[]> = {
  env: ["-u", "--unset", "-S", "--split-string", "-a", "--argv0"],
  exec: ["-a"],
  nice: ["-n", "--adjustment"],
  ionice: ["-c", "-n", "-p", "-P", "-u", "--class", "--classdata", "--pid", "--pgid", "--uid"],
  time: ["-f", "-o", "--format", "--output"],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  gtimeout: ["-s", "-k", "--signal", "--kill-after"],
  sudo: [
    "-u",
    "-g",
    "-C",
    "-D",
    "-p",
    "-r",
    "-t",
    "-U",
    "-h",
    "--user",
    "--group",
    "--chdir",
    "--close-from",
    "--chroot",
    "--command-timeout",
    "--role",
    "--type",
    "--host",
    "--prompt",
    "-R",
    "-T",
  ],
  doas: ["-u", "-C"],
  caffeinate: ["-t", "-w"],
  // `-q`/`--equexit` takes an OPTIONAL value (usage output): `watch -q 3 rm …` runs `rm`, `watch -q
  // rm …` runs `rm` too, and the write strip reads the word after the flag as the cycles value either
  // way. The deletion rule never asks this table and judges the `rm` in both spellings.
  watch: ["-n", "--interval", "-q", "--equexit"],
  // `strace -U <columns>` takes a value, though its single-letter shape reads as a boolean cluster.
  xargs: [
    "-I",
    "-n",
    "-P",
    "-L",
    "-d",
    "-E",
    "-s",
    "-a",
    "--max-args",
    "--max-procs",
    "--max-lines",
    "--delimiter",
    "--arg-file",
  ],
  stdbuf: ["-i", "-o", "-e", "--input", "--output", "--error"],
  strace: ["-o", "-P", "-e", "-s", "-U"],
  ltrace: ["-o", "-e", "-n", "-x"],
  unshare: [
    "-l",
    "--load-interp",
    "--propagation",
    "-R",
    "--root",
    "-w",
    "--wd",
    "-S",
    "--setuid",
    "-G",
    "--setgid",
    "--map-user",
    "--map-group",
    "--map-users",
    "--map-groups",
    "--owner",
    "--setgroups",
    "--monotonic",
    "--boottime",
  ],
  chroot: ["--userspec", "--groups"],
  nsenter: ["-t", "--target", "-N", "--net-socket", "-W", "--wdns", "-r", "--root", "-w", "--wd"],
  firejail: ["--name", "--root", "--home", "--net", "--dns", "--include", "--profile", "--user"],
};
