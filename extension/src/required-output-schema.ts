import { Type } from "@sinclair/typebox";

const requiredOutputObject = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 200 }),
  verify: Type.Optional(Type.Union([Type.Literal("changed-files"), Type.Literal("line-count")])),
  paths: Type.Optional(Type.Array(Type.String())),
  path: Type.Optional(Type.String({ minLength: 1 })),
  maxLines: Type.Optional(Type.Integer({ minimum: 0 })),
  expected: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Number()])),
});

/** The optional dispatch-tool argument shared by single and parallel dispatches. */
export const requiredOutputParams = {
  requiredOutputs: Type.Optional(
    Type.Array(Type.Union([Type.String({ minLength: 1, maxLength: 200 }), requiredOutputObject]), {
      minItems: 1,
      maxItems: 100,
      description:
        "Required final-report sections. Each child-claimed item is a top-level `## <name>` heading followed by content; object items may ask the harness to verify changed files or a file line count.",
    }),
  ),
};
