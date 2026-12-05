/** lib/lean-bad-ticket-text — the ticket bodies of the refused-ticket tests. */
import { createHash } from "node:crypto";

export const digest = (text: string): string => createHash("sha256").update(text).digest("hex");
export const block = (spec: unknown): string => `\`\`\`pi-spec v1\n${JSON.stringify(spec)}\n\`\`\``;
export const criterion = (over: object): object => ({ id: "AC1", text: "a", verify: "test", ...over });
export const spec = (over: object): string =>
  block({ problem: "p", criteria: [criterion({})], size: "S", ...over });
