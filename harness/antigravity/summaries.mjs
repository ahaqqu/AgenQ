// The small session index Antigravity maintains next to its trajectories:
// conversation_summaries.db. It is the only SQLite file this adapter opens —
// per-step usage and chat come from the plain JSONL transcripts.
//
// Native path first (read-only). If that fails — WAL without a -shm index,
// a sandbox that denies the native path, a half-written DB — stage a private
// copy under cfg.cacheDir and open that read-write so SQLite can recover the
// WAL. Failures degrade to an empty session list, never a thrown poll.
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { rows } from "../lib.mjs";
import { cfg } from "./config.mjs";

const SIDECARS = ["", "-wal", "-shm"];

function parseTime(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v > 1e12 ? v : Math.round(v * 1000);
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? ms : null;
}

function stageCopy() {
  mkdirSync(cfg.cacheDir, { recursive: true });
  const dest = join(cfg.cacheDir, "conversation_summaries.db");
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
      return {
        db: null,
        error: `conversation_summaries.db unreadable (${native?.message ?? native}; staged copy: ${staged?.message ?? staged})`,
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
