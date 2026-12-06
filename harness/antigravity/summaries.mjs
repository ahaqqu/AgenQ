// The small session index Antigravity maintains next to its trajectories:
// conversation_summaries.db. It is the only SQLite file this adapter opens —
// per-step usage and chat come from the plain JSONL transcripts.
//
// Native path first (read-only). If that fails — WAL without a -shm index,
// a sandbox that denies the native path, a half-written DB — stage a private
// copy under cfg.cacheDir and open that read-write so SQLite can recover the
// WAL. Failures degrade to an empty session list, never a thrown poll.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { rows } from "../lib.mjs";
import { cfg } from "./config.mjs";

const SIDECARS = ["", "-wal", "-shm"];

// One private 0700 directory per process. A shared/predictable path under
// /tmp is a symlink/TOCTOU target on a multi-user machine; mkdtemp gives a
// random name and mode 0700 even when the cache root is a user cache.
let stageDir = null;
let lastLoggedError = null;

function logStageError(detail) {
  if (detail === lastLoggedError) return;
  lastLoggedError = detail;
  console.error(`[antigravity] ${detail}`);
}

// The summary columns are RFC3339 strings on current builds; some builds may
// hand back epoch seconds or milliseconds. lib's s2ms() always assumes seconds,
// so it cannot be used for the numeric branch without multiplying milliseconds by 1000.
function parseTime(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v > 1e12 ? v : Math.round(v * 1000);
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

function stageCopy() {
  mkdirSync(cfg.cacheDir, { recursive: true, mode: 0o700 });
  // A cache dir that resolves to the live data dir could overwrite the live
  // DB or its sidecars. Reject it; the warning is generic to the client.
  const liveDir = realpathSync(dirname(cfg.summariesDb));
  const cacheReal = realpathSync(cfg.cacheDir);
  if (liveDir === cacheReal) {
    throw new Error("--antigravity-cache must differ from the Antigravity data directory");
  }
  stageDir ??= mkdtempSync(join(cfg.cacheDir, "stage-"));
  const dest = join(stageDir, "conversation_summaries.db");
  for (const suffix of SIDECARS) {
    const src = cfg.summariesDb + suffix;
    // A stale sidecar from a previous stage would be applied to the fresh DB;
    // drop it when the live install no longer has one.
    if (existsSync(src)) copyFileSync(src, dest + suffix);
    else rmSync(dest + suffix, { force: true });
  }
  return dest;
}

/** Open the summary index. Returns { db, error, staged }. */
export function openSummaries() {
  if (!existsSync(cfg.summariesDb)) {
    return { db: null, error: null, staged: false };
  }
  try {
    return { db: new Database(cfg.summariesDb, { readonly: true }), error: null, staged: false };
  } catch (native) {
    try {
      // The staged copy is ours, so opening it read-write is safe and lets
      // SQLite rebuild a missing -shm from the copied WAL.
      const db = new Database(stageCopy());
      return { db, error: null, staged: true };
    } catch (staged) {
      // Keep the detailed path/exception server-side; the board's warning
      // payload is client-visible and must not leak local filesystem data.
      logStageError(
        `conversation_summaries.db unreadable: ${native?.message ?? native}; ` +
          `staged copy failed: ${staged?.message ?? staged}`,
      );
      return {
        db: null,
        error: "conversation_summaries.db unreadable (staged copy unavailable)",
        staged: false,
      };
    }
  }
}

function tableColumns(db, table) {
  return new Set(rows(db, `PRAGMA table_info(${table})`).map((r) => r.name));
}

/** Read and normalize every summary row. `db` is injectable for tests. */
export function readSummaries(db) {
  if (!db) return { rows: [], error: null };
  let cols;
  try {
    cols = tableColumns(db, "conversation_summaries");
  } catch (e) {
    return { rows: [], error: `conversation_summaries unreadable: ${e?.message ?? e}` };
  }
  if (!cols.has("conversation_id")) {
    return { rows: [], error: "conversation_summaries has no conversation_id column" };
  }
  const col = (name) => (cols.has(name) ? name : "NULL");
  let raw;
  try {
    raw = rows(
      db,
      `SELECT conversation_id AS id,
              ${col("title")} AS title,
              ${col("preview")} AS preview,
              ${col("step_count")} AS step_count,
              ${col("last_modified_time")} AS last_modified_time,
              ${col("workspace_uris")} AS workspace_uris,
              ${col("status")} AS status,
              ${col("project_id")} AS project_id,
              ${col("agent_name")} AS agent_name,
              ${col("parent_conversation_id")} AS parent_conversation_id,
              ${col("nesting_depth")} AS nesting_depth,
              ${col("not_fully_idle")} AS not_fully_idle,
              ${col("killed")} AS killed,
              ${col("last_user_input_time")} AS last_user_input_time
       FROM conversation_summaries`,
    );
  } catch (e) {
    return { rows: [], error: `conversation_summaries query failed: ${e?.message ?? e}` };
  }

  // Older/other builds may only carry the normalized edge table; treat the
  // summary column as primary and this as a fallback.
  const parents = new Map();
  try {
    for (const r of rows(db, `SELECT conversation_id, parent_id FROM conversation_parents`)) {
      if (r.parent_id) parents.set(r.conversation_id, r.parent_id);
    }
  } catch {
    // optional table
  }

  const out = raw.map((r) => {
    let workspaces = [];
    if (Array.isArray(r.workspace_uris)) workspaces = r.workspace_uris;
    else if (typeof r.workspace_uris === "string" && r.workspace_uris.trim()) {
      try {
        const parsed = JSON.parse(r.workspace_uris);
        if (Array.isArray(parsed)) workspaces = parsed;
      } catch {
        // a malformed column must not hide the session
      }
    }
    return {
      id: String(r.id),
      title: r.title ? String(r.title) : null,
      preview: r.preview ? String(r.preview) : null,
      stepCount: Number(r.step_count) || 0,
      lastModified: parseTime(r.last_modified_time),
      lastUserInputTime: parseTime(r.last_user_input_time),
      status: r.status ? String(r.status) : null,
      projectId: r.project_id ? String(r.project_id) : null,
      agentName: r.agent_name ? String(r.agent_name) : null,
      parentId: r.parent_conversation_id ? String(r.parent_conversation_id) : parents.get(r.id) ?? null,
      depth: Number(r.nesting_depth) || 0,
      notFullyIdle: Number(r.not_fully_idle) === 1,
      killed: Number(r.killed) === 1,
      workspaces,
    };
  });
  out.sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0));
  return { rows: out, error: null };
}

/** One-shot read used by snapshot/stats. */
export function loadSummaries() {
  const { db, error } = openSummaries();
  if (!db) return { rows: [], error };
  try {
    return readSummaries(db);
  } finally {
    db.close();
  }
}
