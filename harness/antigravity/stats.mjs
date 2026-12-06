// Long-history usage for the /stats.html dashboard. Every Antigravity model
// step carries its own model id, input/cache-read/output token counts and
// timestamp in the conversation transcript, so usage can be attributed to the
// local hour. The fold is incremental and shared with the board snapshot;
// only the merge/rollup is specific to this page.
import { emptyStats, mergeUsage } from "../lib.mjs";
import { aggregateFor } from "./state.mjs";
import { projectContext } from "./paths.mjs";
import { loadSummaries } from "./summaries.mjs";

const YIELD_MS = 50; // event-loop budget between conversations
const yieldToLoop = () => new Promise((r) => setTimeout(r, 0));

let cache = null;
let inflight = null;
const TTL_MS = 60_000;

export async function stats() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  // Share one cold walk: a second stats tab must not start a second pass, and
  // the board's poll gets a turn between conversations (see yieldToLoop).
  if (inflight) return inflight;
  inflight = compute()
    .then((value) => {
      cache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Test seam: drop the memoized answer. */
export function resetStats() {
  cache = null;
}

async function compute() {
  const { rows, error } = loadSummaries();
  if (error) throw new Error(error);
  if (!rows.length) return emptyStats("hour");

  const ctx = projectContext(rows);
  const usage = new Map();
  const sessions = [];
  let from = Infinity;
  let to = 0;
  let lastWorkAt = Date.now();

  for (const row of rows) {
    if (Date.now() - lastWorkAt >= YIELD_MS) {
      await yieldToLoop();
      lastWorkAt = Date.now();
    }
    const agg = aggregateFor(row.id, { drain: true });
    const project = ctx.projectOf(row);
    for (const u of agg.usageByHour.values()) {
      mergeUsage(usage, u.at, project, u.provider, u.model, u);
    }
    const firstAt = agg.firstAt ?? row.lastModified ?? row.lastUserInputTime ?? null;
    const lastAt = Math.max(agg.lastAt ?? 0, row.lastModified ?? 0) || firstAt;
    sessions.push({
      firstAt,
      lastAt,
      project,
      isSubagent: Boolean(row.parentId || row.depth > 0),
    });
    if (firstAt != null && firstAt < from) from = firstAt;
    if (lastAt != null && lastAt > to) to = lastAt;
  }

  return {
    coverage: Number.isFinite(from) && to > 0 ? { from, to } : null,
    grain: "hour",
    notes: [
      "Antigravity writes one JSONL transcript per conversation; AgenQ folds the IDE's own model records and ignores the protobuf trajectory DB.",
      "Σ in is board-style input = uncached input + cache-read tokens. Antigravity's transcript does not break out cache-write or thinking tokens, so those columns are 0 for this harness.",
      "The model is the model id on each model step (the thinking-level suffix is shown on the card, not in this grouping), so a conversation that switched models is split across rows.",
      "Deleted conversations are gone from disk and therefore from this dashboard; the span shown is what the Antigravity install still carries.",
    ],
    usage: [...usage.values()],
    sessions,
  };
}
