#!/usr/bin/env bun
/**
 * install.sh's channel wiring (#2919) — the flag parser and the step's position.
 *
 * Nothing in the offline suite pinned how install.sh reads its flags: before
 * this file, a misspelled flag was silently ignored and the install proceeded,
 * and `--help`'s usage text was scraped by an anchor that a new variable above
 * it would silently truncate. Both are pinned here, alongside the ordering
 * contract that makes a failed channel resolution harmless: the step runs before
 * the installer's first side effect, so a refusal leaves the host untouched.
 *
 * These are static reads of install.sh — the script is never executed, so the
 * rows are cheap and cannot install anything.
 */

import { makeAssert, readInstall } from "./lib/install-channel-fixture.ts";

const { assert, failed } = makeAssert();

const script = readInstall();

// ------------------------------------------------------------- the flag parser

{
  assert(
    /--edge\)\s+INSTALL_CHANNEL="edge"/.test(script),
    "--edge selects the edge channel in the flag parser",
  );
  assert(
    /\*\)\s*\n\s*echo "!! Unknown flag/.test(script),
    "an unknown flag is refused rather than silently ignored",
  );
  assert(
    /--help\|-h\)[\s\S]{0,120}?exit 0/.test(script) && /\*\)[\s\S]{0,200}?exit 1/.test(script),
    "--help exits 0 and an unknown flag exits 1 — the two arms are distinguishable",
  );
  assert(
    script.includes('INSTALL_CHANNEL="release"'),
    "the default channel is release, so a flag-less run does not get the mainline",
  );
}

{
  // `--help` prints the header comment up to the IMAGE_MODE assignment. Both
  // channels must be inside that window, or the usage text names a flag the
  // operator cannot see documented.
  const anchor = script.indexOf('IMAGE_MODE="auto"');
  assert(anchor > 0, "the --help scraper's IMAGE_MODE anchor is present");
  const usage = script.slice(0, anchor);
  assert(
    usage.includes("release") && usage.includes("--edge"),
    "the usage text names both channels within the scraped region",
  );
  for (const flag of ["--build", "--pull-only", "--help"]) {
    assert(usage.includes(flag), `the usage text still documents ${flag}`);
  }
  // The assignment the parser reads must not be the line the scraper stops on
  // before it is reached — IMAGE_MODE is read below the loop, so it has to be
  // assigned before the loop starts or `set -u` makes the first --build fatal.
  const loop = script.indexOf('for arg in "$@"');
  assert(
    script.indexOf('IMAGE_MODE="auto"') < loop,
    "IMAGE_MODE is assigned before the flag loop, so --build does not trip set -u",
  );
}

// ------------------------------------------------------- the step's position

{
  const channelCall = script.indexOf('install_checkout_channel "$INSTALL_CHANNEL"');
  const marker = script.indexOf("# first side effect");
  const build = script.indexOf("./build.sh standard");
  assert(
    channelCall !== -1 && marker !== -1 && channelCall < marker,
    "the channel step runs before the installer's first side effect",
  );
  assert(
    channelCall !== -1 && build !== -1 && channelCall < build,
    "the channel step runs before the prompt build, so a failed resolution builds nothing",
  );
  assert(
    /install_checkout_channel "\$INSTALL_CHANNEL" \|\| \{[\s\S]{0,220}?exit 1/.test(script),
    "a refused channel step exits non-zero instead of continuing the install",
  );
  assert(
    script.includes('source "$ENSEMBLE_DIR/install-channel.sh"'),
    "install.sh sources the channel helper rather than inlining it (the 500-line cap)",
  );
}

process.exit(failed() === 0 ? 0 : 1);
