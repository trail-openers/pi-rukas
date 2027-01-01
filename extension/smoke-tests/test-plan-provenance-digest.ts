import assert from "node:assert/strict";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { withProvenance } from "../src/plan-provenance.ts";

const first = { line: "first attribution", marker: { run: "same-run" } };
const second = { line: "second attribution", marker: { run: "same-run" } };
const body = withProvenance("## Context & motivation\n\nBody", first);
const firstDigest = reviewedDigestOf("Title", body, { provenance: first });
const secondDigest = reviewedDigestOf("Title", body, { provenance: second });
assert.notEqual(
  firstDigest,
  secondDigest,
  "changing the visible provenance line must change the reviewed digest even when the marker is unchanged",
);
