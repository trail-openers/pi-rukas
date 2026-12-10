import { parseProofReply, proofReplyEvidence } from "../../extension/src/lean-direct-proof-review-checks.ts";
const lines: string[] = [];
for (let i = 0; i < 9; i++) lines.push(`FINDING: HIGH | proof-checks/c${i}.sh | sh proof-checks/c${i}.sh | claim number ${i}`);
lines.push("REVIEW: DONE");
const text = lines.join("\n");
const ev = proofReplyEvidence(text);
console.log("shaped", ev.shaped, "valid", ev.valid.length, "stated", ev.stated.length);
const p = parseProofReply(text);
console.log("parse ok", p.ok, p.ok ? `findings=${p.findings.length}` : p.why);
