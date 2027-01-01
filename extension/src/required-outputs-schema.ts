import { Type } from "@sinclair/typebox";
import { REQUIRED_OUTPUTS_MAX, REQUIRED_OUTPUT_NAME_MAX } from "./required-outputs.ts";

const name = Type.String({ minLength: 1, maxLength: REQUIRED_OUTPUT_NAME_MAX });

/** The agent-callable declaration: a label, or a label plus harness-derived verification. */
export const requiredOutputItemSchema = Type.Union([
  name,
  Type.Object({
    name,
    verify: Type.Optional(Type.Union([Type.Literal("changed-files"), Type.Literal("line-count")])),
    path: Type.Optional(Type.String({ minLength: 1 })),
    expected: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Number()])),
  }),
]);

export const requiredOutputsParam = {
  requiredOutputs: Type.Optional(
    Type.Array(requiredOutputItemSchema, {
      minItems: 1,
      maxItems: REQUIRED_OUTPUTS_MAX,
    }),
  ),
};
