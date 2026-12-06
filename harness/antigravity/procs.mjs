// Liveness for Antigravity is per-install, not per-session: the IDE is a
// single Electron app and every conversation lives inside it. The board's
// "exited" state is still useful — if no `antigravity` process appears in
// /proc, a session that says RUNNING is stale. When the app is alive the
// adapter leaves `live` unknown (null) rather than pretending to know
// per-session process life.
import { readdirSync, readFileSync } from "node:fs";

let cached = { at: 0, value: false };

export function antigravityRunning() {
  const now = Date.now();
  if (now - cached.at < 1000) return cached.value;
  let value = false;
  let names = [];
  try {
    names = readdirSync("/proc");
  } catch {
    cached = { at: now, value: false };
    return false;
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      if (readFileSync(`/proc/${name}/comm`, "utf8").trim() !== "antigravity") continue;
      if (uid != null) {
        // Another local user running a same-named process must not make this
        // user's sessions look alive.
        const owner = /^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${name}/status`, "utf8"))?.[1];
        if (owner == null || Number(owner) !== uid) continue;
      }
      value = true;
      break;
    } catch {
      // process exited between readdir and read
    }
  }
  cached = { at: now, value };
  return value;
}
