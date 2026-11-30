/**
 * lean-direct-length-rebuy — the ONE reader of the switch that re-buys a direct child cut at its
 * output cap before it wrote anything.
 *
 * pi-ab-bench c40 and c42 (toqito): the direct seat spent its turn reasoning, the turn ended at the
 * model's output cap (`stopReason: "length"`, `ok` still true), the tree was unchanged, and the run
 * fell through to the classic route after 1.5 and 6 minutes. On (the shipped default), such a child
 * is re-bought once under the step's re-buy purse, with a note to keep its reasoning short and start
 * editing early. A cut child that DID write is kept as it is: the fold reads the tree. Off (`"0"`),
 * the child's empty tree falls through, as before. Only the literal `"0"` turns it off.
 */

/** Whether a direct child cut at its output cap with an unchanged tree is re-bought once. */
export function leanDirectLengthRebuyEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_LENGTH_REBUY !== "0";
}

/** The note the re-bought child's brief ends with. */
export const LENGTH_REBUY_NOTE = [
  "",
  "## Your previous attempt",
  "Your previous attempt on this issue used its whole output on reasoning and was cut off before it",
  "changed any file. Keep your reasoning short: read the code you need, then start editing files",
  "early and refine them as you go. Work done in files is kept; reasoning that runs out is not.",
].join("\n");
