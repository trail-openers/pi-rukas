/**
 * A callable failure count used by the smoke-test assertion rigs.
 *
 * Functions have a numeric `length` at runtime (their arity), so that property
 * can never represent the count. The function-valued override makes numeric
 * reads, comparisons, and truthiness checks a TypeScript error while leaving
 * the correct `accessor()` call form unchanged.
 */
export type FailureAccessor<T> = {
  (): T;
  length: () => "call the accessor";
};
