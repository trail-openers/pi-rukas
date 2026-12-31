#!/usr/bin/env bun
import assert from "node:assert/strict";
import { planTitle } from "../src/plan-types.ts";

const titles = [
	"fix (retry. now) handling",
	"fix `retry. now` handling",
	"fix (retry: now) handling",
	"fix `retry: now` handling",
];

assert.deepEqual(
	titles.map((title) => planTitle("descriptor", "bug", title)),
	titles.map((title) => `Bug: ${title}`),
	"balanced markup must not turn clause punctuation into a title cut",
);
