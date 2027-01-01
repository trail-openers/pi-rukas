/**
 * Mask comments and inline tables for the keyed walker. String contents remain
 * available for dependency-entry matching; multiline string line breaks are
 * flattened so their contents cannot become TOML structure. Backslash escapes
 * only basic strings.
 */
export function sanitizeKeyedToml(content: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  let multiline: string | null = null;
  let inlineDepth = 0;
  let comment = false;
  const masked = (c: string): string => (c === "\n" || c === "\r" ? c : " ");
  const mask = (count: number): void => {
    for (let n = 0; n < count && i < content.length; n++) {
      out += masked(content[i] ?? "");
      i++;
    }
  };
  const keep = (count: number): void => {
    for (let n = 0; n < count && i < content.length; n++) {
      const c = content[i] ?? "";
      out += c === "\n" || c === "\r" ? " " : c;
      i++;
    }
  };
  while (i < content.length) {
    const c = content[i] ?? "";
    if (multiline !== null) {
      const emit = inlineDepth > 0 ? mask : keep;
      if (multiline === '"""' && c === "\\") {
        emit(2);
        continue;
      }
      if (c === multiline[0]) {
        let run = 0;
        while (content[i + run] === multiline[0]) run++;
        emit(run);
        if (run >= 3) multiline = null;
        continue;
      }
      emit(1);
      continue;
    }
    if (comment) {
      if (c === "\n") {
        comment = false;
        out += c;
      } else out += masked(c);
      i++;
      continue;
    }
    if (quote !== null) {
      if (c === "\n") {
        quote = null;
        out += inlineDepth > 0 ? masked(c) : c;
        i++;
        continue;
      }
      if (quote === '"' && c === "\\") {
        if (inlineDepth > 0) mask(2);
        else {
          out += c;
          i++;
          if (i < content.length) {
            out += content[i] ?? "";
            i++;
          }
        }
        continue;
      }
      if (c === quote) quote = null;
      if (inlineDepth > 0) mask(1);
      else {
        out += c;
        i++;
      }
      continue;
    }
    if (c === "#") {
      comment = true;
      mask(1);
      continue;
    }
    const triple = c === '"' || c === "'" ? content.slice(i, i + 3) : "";
    if (triple === '"""' || triple === "'''") {
      multiline = triple;
      if (inlineDepth > 0) mask(3);
      else keep(3);
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      if (inlineDepth > 0) mask(1);
      else {
        out += c;
        i++;
      }
      continue;
    }
    if (c === "{") {
      inlineDepth++;
      mask(1);
      continue;
    }
    if (c === "}" && inlineDepth > 0) {
      inlineDepth--;
      mask(1);
      continue;
    }
    if (inlineDepth > 0) mask(1);
    else {
      out += c;
      i++;
    }
  }
  return out;
}
