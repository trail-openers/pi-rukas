#!/usr/bin/env bun
import assert from "node:assert/strict";
import { collapseEvents } from "../src/spawn-collapse-events.ts";

const thinking = collapseEvents(
  {
    type: "agent_end",
    messages: [
      {
        role: "assistant",
        stopReason: "end_turn",
        content: [{ type: "thinking", thinking: "private reasoning" }],
      },
    ],
  } as never,
  null,
  "explore",
  1,
  0,
  "child stderr",
  true,
);
assert.equal(thinking.answerFromAssistant, false);
assert.equal(thinking.thinkingOnly, true);

const stderrOnly = collapseEvents(null, null, "explore", 1, 0, "child stderr", true);
assert.equal(stderrOnly.answerFromAssistant, false);
assert.equal(stderrOnly.text, "child stderr");

const answered = collapseEvents(
  {
    type: "agent_end",
    messages: [
      {
        role: "assistant",
        stopReason: "end_turn",
        content: [{ type: "text", text: "Markdown answer" }],
      },
    ],
  } as never,
  null,
  "explore",
  1,
  0,
  "",
  true,
);
assert.equal(answered.answerFromAssistant, true);
assert.equal(answered.text, "Markdown answer");
console.log("ask answer provenance: all groups passed");
