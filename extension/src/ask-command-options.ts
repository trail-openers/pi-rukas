/** Option-token helpers shared by the read-only command policies. */

export const optionName = (word: string): string => word.split("=", 1)[0] ?? word;

/** GNU accepts unique long-option prefixes; judge those prefixes as the full option. */
export function longOptionIsPrefix(arg: string, full: string): boolean {
  if (!arg.startsWith("--") || arg === "--") return false;
  const name = optionName(arg);
  return name.length > 2 && full.startsWith(name);
}

export function hasLongOptionPrefix(
  args: readonly string[],
  fullNames: readonly string[],
): boolean {
  return args.some((arg) => fullNames.some((full) => longOptionIsPrefix(arg, full)));
}

export function hasShortOption(args: readonly string[], chars: string): boolean {
  return args.some(
    (arg) =>
      arg.startsWith("-") &&
      !arg.startsWith("--") &&
      [...arg.slice(1)].some((char) => chars.includes(char)),
  );
}
