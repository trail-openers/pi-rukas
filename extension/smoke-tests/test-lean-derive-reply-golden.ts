#!/usr/bin/env bun
/**
 * lean-derive-reply — with the DECISION reply taken out, the brief and the spec parser are the base's.
 *
 * The fixture is the output of `derivePrompt` and `parseDerivedBlock` at the commit it names. The DECISION
 * section is one block at the end of the brief, so the rest is compared byte for byte.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { DECISION_BRIEF, derivePrompt, parseDerivedBlock } from "../src/lean-derive-reply.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const golden = JSON.parse(
  readFileSync(path.join(import.meta.dirname, "fixtures/lean-derive-reply-base.json"), "utf8"),
) as {
  issue: { title: string; body: string };
  prompt: string;
  replies: { text: string; parsed: unknown }[];
};

const prompt = derivePrompt(golden.issue);
assert(
  prompt === `${golden.prompt}\n${DECISION_BRIEF}`,
  "the brief is the base's bytes, then the DECISION section and nothing else",
);
for (const phrase of ["changes what is built", "not settled by the issue text", "taste"])
  assert(DECISION_BRIEF.includes(phrase), `the section says ${JSON.stringify(phrase)}`);
assert(golden.replies.length === 10, "the golden holds its ten replies");
for (const [i, { text, parsed }] of golden.replies.entries())
  assert(
    JSON.stringify(parseDerivedBlock(text) ?? null) === JSON.stringify(parsed),
    `reply ${String(i)} parses to the base's bytes`,
  );

process.exit(failures());
