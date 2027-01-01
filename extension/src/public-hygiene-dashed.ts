/** Dashed code-index spellings and their boundary-aware replacement. */

/** Raw slash-to-dash and the code-index normalised spelling of one absolute path. */
export function dashedSpellings(dir: string): string[] {
  return [...new Set([dir.replace(/\//g, "-"), dashedIndexName(dir)])];
}

/** The codebase-memory project-name alphabet and trimming rules. */
function dashedIndexName(dir: string): string {
  let name = "";
  for (const byte of Buffer.from(dir)) {
    const c = String.fromCharCode(byte);
    name += /[A-Za-z0-9._-]/.test(c) ? c : byte >= 0x80 ? byte.toString(16) : "-";
  }
  return (
    name
      .replace(/-+/g, "-")
      .replace(/\.+/g, ".")
      .replace(/^[-.]+/, "")
      .replace(/-+$/, "") || "root"
  );
}

/** Dashed names use the code-index token boundary, not the absolute-path boundary. */
export function replaceDashedRoot(
  text: string,
  root: string,
  placeholder: string,
  project = false,
): string {
  if (root === "" || !text.includes(root)) return text;
  const flank = /[A-Za-z0-9_-]/;
  let out = "";
  let from = 0;
  let cursor = text.indexOf(root, from);
  while (cursor >= 0) {
    let end = cursor + root.length;
    // A plan-base worktree has one random 16-hex segment after pi-plan-base.
    // Consume only that actual suffix; arbitrary token characters would swallow
    // near-miss siblings and sentence punctuation before the flank check.
    if (project) {
      const suffix = /^-[0-9a-f]{16}/.exec(text.slice(end));
      if (suffix) end += suffix[0].length;
    }
    const before = cursor === 0 ? undefined : text[cursor - 1];
    const after = text[end];
    if (
      (before === undefined || !flank.test(before)) &&
      (after === undefined || !flank.test(after))
    ) {
      out += text.slice(from, cursor) + placeholder;
      from = end;
    } else {
      out += text.slice(from, end);
      from = end;
    }
    cursor = text.indexOf(root, from);
  }
  return out + text.slice(from);
}
