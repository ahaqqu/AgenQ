// Path/project helpers shared by snapshot assembly, detail and stats. Kept
// out of snapshot.mjs so the lazy endpoints do not import the board's
// assembly module just to resolve a workspace URI.
import { fileURLToPath } from "node:url";
import { projectFromDir } from "../lib.mjs";

/** file:///home/me/proj → /home/me/proj; already-plain paths pass through. */
export function uriToPath(uri) {
  const s = String(uri ?? "").trim();
  if (!s) return null;
  if (s.startsWith("file://")) {
    try {
      return fileURLToPath(s);
    } catch {
      try {
        return decodeURIComponent(s.slice("file://".length));
      } catch {
        return s.slice("file://".length);
      }
    }
  }
  return s;
}

/** Resolve each conversation's own directory and its run's project. */
export function projectContext(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const dirOf = new Map();
  for (const r of rows) {
    const own = (r.workspaces ?? [])
      .filter((u) => typeof u === "string")
      .map(uriToPath)
      .find(Boolean) ?? null;
    dirOf.set(r.id, own);
  }
  const rootOf = (row) => {
    let cur = row;
    const seen = new Set();
    while (cur.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) {
      seen.add(cur.id);
      cur = byId.get(cur.parentId);
    }
    return cur;
  };
  const projectByRoot = new Map();
  const projectByGroup = new Map();
  for (const r of rows) {
    const root = rootOf(r);
    if (root.id !== r.id) continue;
    const p = projectFromDir(dirOf.get(r.id)) ?? null;
    projectByRoot.set(r.id, p);
    if (r.projectId && p && !projectByGroup.has(r.projectId)) projectByGroup.set(r.projectId, p);
  }
  const projectOf = (row) => {
    const root = rootOf(row);
    return (
      projectByRoot.get(root.id) ??
      (row.projectId ? projectByGroup.get(row.projectId) : null) ??
      projectFromDir(dirOf.get(row.id)) ??
      null
    );
  };
  const directoryOf = (row) => {
    if (dirOf.get(row.id)) return dirOf.get(row.id);
    const root = rootOf(row);
    return dirOf.get(root.id) ?? null;
  };
  return { dirOf, rootOf, projectOf, directoryOf };
}
