// AgenQ Antigravity config: argv/env parsing and the paths every other
// module needs. Antigravity keeps its own data under ~/.gemini/antigravity:
// a small SQLite summary index (session list, titles, parent links, status)
// and one plain JSONL transcript per conversation. The adapter reads both
// read-only and never opens the per-conversation SQLite trajectory.
import { join } from "node:path";
import { homedir } from "node:os";

export function parseArgs(argv, env = process.env) {
  const take = (flag) => {
    const i = argv.indexOf(flag);
    if (i >= 0) return argv[i + 1];
    return undefined;
  };
  const dir =
    take("--antigravity-dir") ??
    env.ANTIGRAVITY_DIR ??
    join(homedir(), ".gemini", "antigravity");
  const cacheHome = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return {
    // the server's own --port is monitor.mjs's business
    windowHours: Number(take("--window-hours") ?? 12),
    dir,
    summariesDb: take("--antigravity-db") ?? env.ANTIGRAVITY_SUMMARIES_DB ?? join(dir, "conversation_summaries.db"),
    brainDir: join(dir, "brain"),
    // staging copies live here when the live DB cannot be opened read-only
    // (WAL with no -shm, a sandbox that denies the native path, …)
    cacheDir:
      take("--antigravity-cache") ??
      env.ANTIGRAVITY_CACHE_DIR ??
      join(cacheHome, "agenq", "antigravity"),
  };
}

export const cfg = parseArgs(process.argv.slice(2));
export const WINDOW_MS = cfg.windowHours * 3600_000;

// A conversation whose latest step is older than this is "sleeping" rather
// than "running" (the same 5-minute rule the SQLite-backed adapters use).
export const ACTIVE_MS = 5 * 60_000;

// One transcript line is already the IDE's display-sized record; the feed
// still caps to the shared conversation limits (../lib.mjs).
export const TRANSCRIPT_NAME = "transcript.jsonl";
export const TRANSCRIPT_FULL_NAME = "transcript_full.jsonl";
