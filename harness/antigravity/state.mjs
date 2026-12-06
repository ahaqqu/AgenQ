// Per-conversation incremental transcript state for the board snapshot.
// One entry per conversation id; the transcript reader appends only new
// bytes, so a poll that sees no new steps touches no file content.
import { join } from "node:path";
import { cfg, TRANSCRIPT_NAME } from "./config.mjs";
import { emptyAgg, refreshTranscript } from "./transcript.mjs";

const entries = new Map();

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
  const next = refreshTranscript(entries.get(id) ?? null, path, { drain });
  entries.set(id, next);
  return next.agg;
}

/** Test seam: forget every cached transcript. */
export function resetAggregates() {
  entries.clear();
}
