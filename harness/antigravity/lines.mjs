// Lazy line cache for the two per-session endpoints (detail + conversation).
// The snapshot folds the same transcript incrementally into counters; this
// cache keeps parsed records only for conversations a user actually opened,
// capped so a long-lived tab cannot grow without bound.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { cfg, TRANSCRIPT_FULL_NAME } from "./config.mjs";
import { isConversationId, transcriptPath } from "./state.mjs";

const READ_CHUNK = 4 * 1024 * 1024;
const CACHE_MAX = 3;
const LINE_MAX = 20_000;

const caches = new Map(); // key -> { ino, offset, decoder, partial, lines, used }

function transcriptFile(id, full) {
  if (!isConversationId(id)) return null;
  return full
    ? join(cfg.brainDir, id, ".system_generated", "logs", TRANSCRIPT_FULL_NAME)
    : transcriptPath(id);
}

function evict() {
  while (caches.size > CACHE_MAX) {
    let oldest = null;
    for (const [k, v] of caches) if (!oldest || v.used < oldest[1].used) oldest = [k, v];
    if (!oldest) return;
    caches.delete(oldest[0]);
  }
}

/** All parsed records in a conversation transcript, in file order. `full`
 *  selects transcript_full.jsonl (falls back to the display copy). */
export function loadLines(id, { full = false } = {}) {
  const path = transcriptFile(id, full);
  if (!path) return [];
  const key = (full ? "full:" : "std:") + id;
  let c = caches.get(key);
  if (!c) c = { ino: null, offset: 0, decoder: new StringDecoder("utf8"), partial: "", lines: [], used: 0 };

  let st;
  try {
    st = statSync(path);
  } catch {
    if (full) return loadLines(id, { full: false });
    c.used = ++tick;
    caches.set(key, c);
    evict();
    return c.lines;
  }
  if (c.ino !== st.ino || st.size < c.offset) {
    c.ino = st.ino;
    c.offset = 0;
    c.partial = "";
    c.decoder = new StringDecoder("utf8");
    c.lines = [];
  }
  if (st.size > c.offset) {
    let fd;
    try {
      fd = openSync(path, "r");
    } catch {
      fd = null;
    }
    if (fd != null) {
      try {
        while (c.offset < st.size) {
          const want = Math.min(READ_CHUNK, st.size - c.offset);
          const buf = Buffer.allocUnsafe(want);
          let got = 0;
          while (got < want) {
            const n = readSync(fd, buf, got, want - got, c.offset + got);
            if (!n) break;
            got += n;
          }
          if (!got) break;
          c.offset += got;
          const parts = (c.partial + c.decoder.write(buf.subarray(0, got))).split("\n");
          c.partial = parts.pop() ?? "";
          for (const raw of parts) {
            const s = raw.trim();
            if (!s) continue;
            try {
              c.lines.push(JSON.parse(s));
            } catch {
              // a corrupt/partial record must not hide the rest of the feed
            }
          }
        }
      } finally {
        closeSync(fd);
      }
      if (c.lines.length > LINE_MAX) c.lines.splice(0, c.lines.length - LINE_MAX);
    }
  }
  c.used = ++tick;
  caches.set(key, c);
  evict();
  return c.lines;
}

let tick = 0;

/** Test seam. */
export function resetLines() {
  caches.clear();
}
