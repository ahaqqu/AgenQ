// The line-splitting half of Antigravity's JSONL readers, shared by the
// board's sync fold and the lazy detail/conversation cache. I/O stays in the
// callers because one path must remain synchronous inside the 1.5s poll while
// the request path yields between chunks.

// A record with no trailing newline is retained across polls. The IDE never
// writes records this large, but a damaged file must not grow memory without
// bound: drop an oversized tail and count it as a bad record.
export const PARTIAL_MAX = 8 * 1024 * 1024;

/** Split one decoded chunk into complete, non-empty JSONL rows, keeping the
 *  unterminated tail in `state.partial`. Returns { lines, overflow }. */
export function takeLines(state, text, { partialMax = PARTIAL_MAX } = {}) {
  const parts = (state.partial + text).split("\n");
  state.partial = parts.pop() ?? "";
  let overflow = false;
  if (state.partial.length > partialMax) {
    state.partial = "";
    overflow = true;
  }
  const lines = [];
  for (const raw of parts) {
    const s = raw.trim();
    if (s) lines.push(s);
  }
  return { lines, overflow };
}
