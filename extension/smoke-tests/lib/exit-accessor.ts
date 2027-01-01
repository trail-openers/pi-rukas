/** A callable count whose public `length` cannot be mistaken for a numeric count. */
export type ExitAccessor<T extends number | boolean> = {
  (): T;
  readonly length: "call the accessor instead of reading .length";
};

/** Preserve the runtime accessor while rejecting `.length` reads by TypeScript. */
export function exitAccessor<T extends number | boolean>(read: () => T): ExitAccessor<T> {
  // Function.length is numeric at runtime; the public type deliberately rejects that read.
  return read as ExitAccessor<T>;
}
