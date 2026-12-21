/**
 * Utilities for extracting structured JSON payloads embedded in Next.js App Router
 * React Server Component (`self.__next_f.push(...)`) script streams.
 */

export function extractNextFlightPayload(html: string): string {
  const chunks: string[] = [];
  const regex = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    try {
      chunks.push(JSON.parse(`"${match[1]}"`) as string);
    } catch {
      // Ignore malformed chunk fragments
    }
  }
  return chunks.join('');
}

/**
 * Extracts a balanced `{...}` or `[...]` JSON substring starting at `startIdx`.
 */
export function extractBalancedJson(source: string, startIdx: number): string | null {
  const open = source[startIdx];
  if (open !== '{' && open !== '[') return null;
  const close = open === '{' ? '}' : ']';

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else {
      if (ch === '"') {
        inString = true;
      } else if (ch === open) {
        depth++;
      } else if (ch === close) {
        depth--;
        if (depth === 0) {
          return source.slice(startIdx, i + 1);
        }
      }
    }
  }
  return null;
}

/**
 * Finds the opening `{` of the JSON object that directly owns `propertyIdx`.
 */
export function findEnclosingObjectStart(source: string, propertyIdx: number): number {
  let depth = 0;
  let inString = false;

  for (let i = propertyIdx - 1; i >= 0; i--) {
    const ch = source[i];
    if (ch === '"') {
      // Count preceding backslashes to check whether quote is escaped
      let bs = 0;
      for (let j = i - 1; j >= 0 && source[j] === '\\'; j--) bs++;
      if (bs % 2 === 0) inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '}') depth++;
    else if (ch === '{') {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

/**
 * React Flight escapes any literal string that starts with `$` as `$$`
 * (and represents `undefined` as `"$undefined"`).
 */
export function unescapeRscString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value === '$undefined' || value === '$null') return null;
  if (value.startsWith('$$')) return value.slice(1);
  return value;
}
