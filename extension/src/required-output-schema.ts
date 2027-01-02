import { Type } from "@sinclair/typebox";

const requiredOutputObject = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 200 }),
  verify: Type.Optional(Type.Union([Type.Literal("changed-files"), Type.Literal("line-count")])),
  /** Expected paths for a harness-derived changed-files item. */
  paths: Type.Optional(Type.Array(Type.String())),
  /** File read by the harness for a line-count item. */
  path: Type.Optional(Type.String({ minLength: 1 })),
  /** Maximum lines the harness accepts for a line-count item. */
  maxLines: Type.Optional(Type.Integer({ minimum: 0 })),
  /** Exact harness-side expectation for either verifier. */
  expected: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Number()])),
});

/** The dispatch-tool argument shared by single and parallel dispatches. */
export const requiredOutputParams = {
  requiredOutputs: Type.Optional(
    Type.Array(Type.Union([Type.String({ minLength: 1, maxLength: 200 }), requiredOutputObject]), {
      minItems: 1,
      maxItems: 100,
      description:
        "Required final-report sections. Each item is a top-level `## <name>` heading followed by content; object items may ask the harness to verify changed files or a file line count.",
    }),
  ),
};
