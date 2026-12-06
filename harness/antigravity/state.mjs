// Per-conversation incremental transcript state for the board snapshot.
// One entry per conversation id; the transcript reader appends only new
// bytes, so a poll that sees no new steps touches no file content.
import { join } from "node:path";
import { cfg, TRANSCRIPT_NAME } from "./config.mjs";
import { emptyAgg, refreshTranscript } from "./transcript.mjs";

const entries = new Map();
const MAX_ENTRIES = 512; // LRU bound: a long-lived monitor must not retain every conversation

/** A raw conversation id arrives from the URL; it becomes a path segment, so
 *  reject separators/dots-first the way the DSH adapter does. */
export function isConversationId(id) {
  return typeof id === "string" && id.length <= 200 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id);
}

export function transcriptPath(id) {
  if (!isConversationId(id)) return null;
  return join(cfg.brainDir, id, ".system_generated", "logs", TRANSCRIPT_NAME);
}

/** Fold whatever the transcript has appended since the last poll. `drain`
 *  reads to EOF (stats); the board takes one chunk and catches up next poll. */
export function aggregateFor(id, { drain = false } = {}) {
  const path = transcriptPath(id);
  if (!path) return emptyAgg();
  const prev = entries.get(id) ?? null;
  if (prev) entries.delete(id); // re-insert below: Map order is the LRU order
  const next = refreshTranscript(prev, path, { drain });
  entries.set(id, next);
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  return next.agg;
}

/** Test seam: forget every cached transcript. */
export function resetAggregates() {
  entries.clear();
}
