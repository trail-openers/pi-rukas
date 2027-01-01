#!/usr/bin/env bun
import { expandArgs } from "../src/commands.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const D = String.fromCharCode(36);
const patterns = [`${D}\``, `${D}'`, `${D}&`, `${D}${D}`, `${D}1`];
const first = `first${patterns.join("")}`;
const args = `${first} second`;
const body = "$ARGUMENTS|$@|$1|$2|$3";
const expected = [args, args, first, "second", "$3"].join("|");
const actual = expandArgs(body, args);

assert(
  actual === expected,
  "expandArgs inserts every argument verbatim, including dollar patterns",
);
assert(
  actual
    .split("|")
    .slice(0, 2)
    .every((part) => part === args),
  "expandArgs does not reprocess patterns inside $ARGUMENTS or $@",
);
assert(actual.includes("$3"), "expandArgs leaves placeholders without a token unchanged");

const tokenArgs = patterns.map((pattern, index) => `token${index + 1}${pattern}`).join(" ");
const tokenBody = "$1|$2|$3|$4|$5";
assert(
  expandArgs(tokenBody, tokenArgs) === tokenArgs.split(" ").join("|"),
  "expandArgs inserts every positional token verbatim",
);
const tenArgs = "a b c d e f g h i j";
const tenBody = Array.from({ length: 10 }, (_, index) => `$${index + 1}`).join("|");
assert(
  expandArgs(tenBody, tenArgs) === tenArgs.split(" ").join("|"),
  "expandArgs treats multi-digit positional placeholders as whole tokens",
);
assert(
  expandArgs("$10", "only-one") === "$10",
  "expandArgs does not partially expand an unknown multi-digit placeholder",
);

process.exit(exit);
