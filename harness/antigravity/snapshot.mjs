// Board snapshot for Antigravity: session list/tree/status from
// conversation_summaries.db, everything else from the per-conversation
// JSONL transcripts (transcript.mjs). Pure assembly is separated from I/O so
// the tree/status/window rules can be tested without a live IDE.
import { keepInWindow } from "../lib.mjs";
import { projectContext } from "./paths.mjs";
import { ACTIVE_MS, WINDOW_MS } from "./config.mjs";
import { aggregateFor } from "./state.mjs";
import { emptyAgg, oneLine } from "./transcript.mjs";
import { loadSummaries } from "./summaries.mjs";
import { antigravityRunning } from "./procs.mjs";

const TICKER_LIMIT = 80;
const YIELD_MS = 50; // event-loop budget between conversations during a poll

/** A conversation is failed only while its last error has not been followed
 *  by a successful model turn; a recovered quota error is not a failure. */
function standingError(agg) {
  if (!agg?.lastError) return null;
  // Steps are ordered by step_index; created_at has second precision, so a
  // tool error can share the second of the model turn that caused it.
  if (agg.lastError.step != null && agg.lastSuccessStep != null) {
    return agg.lastError.step > agg.lastSuccessStep ? agg.lastError : null;
  }
  if (agg.lastError.at == null) return agg.lastLineStatus === "ERROR" ? agg.lastError : null;
  return agg.lastError.at > (agg.lastSuccessAt ?? 0) ? agg.lastError : null;
}

export function statusFor(row, agg, now, appRunning) {
  const lastAt = Math.max(agg?.lastAt ?? 0, row.lastModified ?? 0);
  const runningBySummary = row.status === "CASCADE_RUN_STATUS_RUNNING";
  const failed = Boolean(standingError(agg));
  let status;
  if (row.killed) status = "done";
  else if (failed) status = "failed";
  else if (runningBySummary) status = "running";
  // A RUNNING transcript line is already folded into agg.lastAt; a separate
  // trace branch would be subsumed by this recency check and could only make
  // stale summaries look alive. Keep the harness's RUNNING flag authoritative.
  else if (lastAt && now - lastAt <= ACTIVE_MS) status = "running";
  else if (lastAt) status = "sleep";
  else status = "idle";

  if (!appRunning && (status === "running" || status === "sleep")) {
    // Without the IDE nothing is working: a would-be-running or sleeping
    // conversation is "exited". A completed run keeps its "done" ending.
    status = "exited";
  }
  return status;
}

/** Build the board's session objects from normalized summaries + folded
 *  transcripts. `aggregates` is a Map(id → aggregate). */
export function assemble({ rows, aggregates, now, appRunning }) {
  const ctx = projectContext(rows);
  const cutoff = now - WINDOW_MS;
  const windowRows = rows.map((r) => ({
    id: r.id,
    parentId: r.parentId,
    firstAt: r.lastModified ?? r.lastUserInputTime ?? now,
    lastAt: r.lastModified ?? r.lastUserInputTime ?? now,
  }));
  const keep = keepInWindow(windowRows, cutoff);
  const aggOf = (id) => aggregates.get(id) ?? emptyAgg();

  const nodes = new Map();
  for (const row of rows) {
    if (!keep.has(row.id)) continue;
    const agg = aggOf(row.id);
    const parentId = row.parentId && keep.has(row.parentId) ? row.parentId : null;
    const isSub = Boolean(row.parentId || row.depth > 0);
    const role = isSub ? row.agentName || "subagent" : null;
    const description =
      role && agg.firstUserText
        ? oneLine(agg.firstUserText.replace(/\*\*/g, "").replace(/`/g, ""), 240)
        : null;
    const title =
      row.title ??
      row.preview ??
      (role ? row.agentName ?? null : null) ??
      (agg.firstUserText ? oneLine(agg.firstUserText, 80) : null) ??
      ctx.projectOf(row) ??
      row.id;
    const firstAt = agg.firstAt ?? row.lastModified ?? row.lastUserInputTime ?? null;
    const lastAt = Math.max(agg.lastAt ?? 0, row.lastModified ?? 0) || null;
    const lastTool =
      agg.pendingTool && agg.lastTool ? { ...agg.lastTool, status: "running" } : agg.lastTool;
    nodes.set(row.id, {
      id: row.id,
      title,
      parentId,
      parentSessionId: parentId,
      project: ctx.projectOf(row),
      directory: ctx.directoryOf(row),
      role,
      description,
      model: agg.model,
      thinking: agg.thinking,
      status: statusFor(row, agg, now, appRunning),
      live: appRunning ? null : false,
      requests: agg.requests,
      inputTokens: agg.inputTokens,
      outputTokens: agg.outputTokens,
      cacheRead: agg.cacheRead,
      cacheCreate: 0,
      reasoningTokens: agg.reasoningTokens,
      maxContext: agg.maxContext,
      firstAt,
      lastAt,
      sparkline: agg.sparkline.slice(-120),
      lastError: row.killed ? null : standingError(agg),
      todos: [],
      lastTool,
      children: [],
    });
  }

  for (const s of nodes.values()) {
    if (s.parentId && nodes.has(s.parentId)) nodes.get(s.parentId).children.push(s.id);
  }

  const ticker = [];
  for (const [id, node] of nodes) {
    const agg = aggOf(id);
    for (const t of agg.toolCalls) {
      if ((t.at ?? 0) < cutoff) continue;
      ticker.push({
        sessionId: id,
        tool: t.tool,
        status: t.status,
        at: t.at,
        outputBytes: t.outputBytes ?? null,
        exitCode: t.exitCode ?? null,
      });
    }
    // a tool call can be newer than the summary timestamp; the node's
    // lastAt already folds the transcript, keep the sort honest
    node.lastAt = Math.max(node.lastAt ?? 0, agg.lastAt ?? 0);
  }
  ticker.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));

  const roots = [...nodes.values()]
    .filter((s) => !s.parentId || !nodes.has(s.parentId))
    .map((s) => s.id);
  return { sessions: [...nodes.values()], roots, ticker: ticker.slice(0, TICKER_LIMIT) };
}

export async function snapshot(now = Date.now()) {
  const { rows, error } = loadSummaries();
  const warnings = [];
  if (error) warnings.push(error);
  const appRunning = antigravityRunning();
  const aggregates = new Map();
  // Only conversations that can reach the board need folding; ancestors too,
  // because keepInWindow pulls them in for the tree.
  const cutoff = now - WINDOW_MS;
  const prelim = rows.map((r) => ({
    id: r.id,
    parentId: r.parentId,
    firstAt: r.lastModified ?? r.lastUserInputTime ?? now,
    lastAt: r.lastModified ?? r.lastUserInputTime ?? now,
  }));
  const keep = keepInWindow(prelim, cutoff);
  let parseErrors = 0;
  let lastWorkAt = Date.now();
  for (const row of rows) {
    if (!keep.has(row.id)) continue;
    // One conversation's appended chunk can be a few MB; yield between
    // conversations so a busy install does not freeze the board or a tab.
    if (Date.now() - lastWorkAt >= YIELD_MS) {
      await new Promise((r) => setTimeout(r, 0));
      lastWorkAt = Date.now();
    }
    const agg = aggregateFor(row.id);
    parseErrors += agg.parseErrors;
    aggregates.set(row.id, agg);
  }
  if (parseErrors) warnings.push(`${parseErrors} unreadable transcript line(s) skipped`);
  const out = assemble({ rows, aggregates, now, appRunning });
  return { ...out, warnings };
}
