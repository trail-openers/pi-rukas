/**
 * lib/capture-warns — what `traceWarn` printed while a body ran, for the smoke tests that assert on a
 * stop being logged.
 */

/** Capture what `traceWarn` printed while `body` ran — the ungated log a stop must
 * reach. The hits land in the CALLER's array, so a case can assert on them from
 * inside the very body that produced them (a returned value would not exist yet). */
export async function captureWarns(
  needle: string,
  into: string[],
  body: () => Promise<void>,
): Promise<void> {
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    const text = typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
    if (text.includes(needle)) into.push(text.trim());
    return write(chunk as string | Uint8Array);
  }) as typeof process.stderr.write;
  try {
    await body();
  } finally {
    process.stderr.write = write;
  }
}
