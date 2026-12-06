// Lazy per-session endpoints for Antigravity: the detail panel under an
// Active Now chip, and the live-conversation feed. Both read the conversation
// transcript through the capped line cache (lines.mjs) — only a tab the user
// actually opened pays for it.
import { CONV_TAIL, head, parseCursor, tail } from "../lib.mjs";
import { errorText, lineToItems, mapStepStatus, oneLine } from "./transcript.mjs";
import { loadLines } from "./lines.mjs";
import { loadSummaries } from "./summaries.mjs";
import { uriToPath } from "./paths.mjs";

const CURSOR_PREFIX = "a";
const DETAIL_THINK_CAP = 600;

const typeOf = (line) => String(line?.type ?? "").toUpperCase();
const isResult = (line) => {
  const t = typeOf(line);
  return t === "GENERIC" || t === "ERROR_MESSAGE";
};
const isModel = (line) => typeOf(line) === "PLANNER_RESPONSE";
const isError = (line) =>
  String(line?.status ?? "").toUpperCase() === "ERROR" ||
  String(line?.status ?? "").toUpperCase() === "INVALID" ||
  typeOf(line) === "ERROR_MESSAGE";

function hasUsage(line) {
  return line.input_tokens != null || line.output_tokens != null || line.cache_read_tokens != null;
}

// The conversation tab polls every 2s; the summary index changes slowly, so
// one read serves every open tab for a few seconds.
let titles = { at: 0, map: new Map() };
function summaryTitle(id) {
  try {
    if (Date.now() - titles.at > 5000) {
      const map = new Map();
      for (const r of loadSummaries().rows) map.set(r.id, r.title || r.agentName || null);
      titles = { at: Date.now(), map };
    }
    return titles.map.get(id) ?? null;
  } catch {
    return null;
  }
}

// This is a one-shot view, not a second fold: the board aggregate is bounded
// (60 tool chips, no per-turn history) and deliberately does not retain the
// latest thinking text, current-call arguments or the last five turns, so
// rescanning the cached lines here is cheaper than growing every poll's
// aggregate for a panel one user may open.
export async function sessionDetail(id) {
  const lines = await loadLines(id);
  let currentTool = null;
  let toolPos = -1;
  let toolCount = 0;
  let thinking = null;
  let thinkPos = -1;
  const turns = [];
  const errors = [];
  const tokens = {
    requests: 0,
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheCreate: 0,
    maxContext: 0,
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const at = Date.parse(line.created_at ?? "");
    if (isModel(line)) {
      if (String(line.thinking ?? "").trim()) {
        thinking = { text: tail(line.thinking, DETAIL_THINK_CAP), at: Number.isFinite(at) ? at : null };
        thinkPos = i;
      }
      if (hasUsage(line)) {
        const input = Number(line.input_tokens) || 0;
        const cacheRead = Number(line.cache_read_tokens) || 0;
        const output = Number(line.output_tokens) || 0;
        const prompt = input + cacheRead;
        tokens.requests++;
        tokens.input += prompt;
        tokens.output += output;
        tokens.cacheRead += cacheRead;
        if (prompt > tokens.maxContext) tokens.maxContext = prompt;
        turns.push({
          model: line.model ?? null,
          status: mapStepStatus(line.status),
          started_at: Number.isFinite(at) ? at : null,
          input_tokens: prompt,
          output_tokens: output,
          reasoning_tokens: 0,
          cache_read_input_tokens: cacheRead,
          cache_creation_input_tokens: 0,
        });
      }
      const calls = Array.isArray(line.tool_calls) ? line.tool_calls : [];
      if (calls.length) {
        const c = calls[calls.length - 1];
        const args = JSON.stringify(c?.args ?? {});
        currentTool = {
          name: String(c?.name ?? "").trim() || null,
          status: mapStepStatus(line.status),
          input: args === "{}" ? null : head(args, 800),
          at: Number.isFinite(at) ? at : null,
        };
        toolPos = i;
        toolCount = calls.length;
      }
    }
    if (isError(line)) {
      const text = oneLine(errorText(line), 200);
      if (text) {
        errors.push({
          type: typeOf(line) === "ERROR_MESSAGE" ? "error_message" : "tool_error",
          message: text,
          at: Number.isFinite(at) ? at : null,
        });
      }
    }
  }

  // The tool result is the next GENERIC/ERROR_MESSAGE line; for a multi-call
  // model turn it is the Nth result. While it is still RUNNING the chip says
  // running, not "completed" just because the model finished composing it.
  if (currentTool && toolPos >= 0) {
    let seen = 0;
    let result = null;
    for (let i = toolPos + 1; i < lines.length; i++) {
      if (isModel(lines[i])) break;
      if (!isResult(lines[i])) continue;
      seen++;
      if (seen >= toolCount) {
        result = lines[i];
        break;
      }
    }
    currentTool.status = result
      ? typeOf(result) === "ERROR_MESSAGE"
        ? "error"
        : mapStepStatus(result.status)
      : "running";
  }

  // A long thinking block is cut in display-sized transcript.jsonl; the
  // full copy has the same step_index and the rest of the text.
  if (thinking && thinkPos >= 0 && Array.isArray(lines[thinkPos].truncated_fields) &&
      lines[thinkPos].truncated_fields.includes("thinking")) {
    const full = await loadLines(id, { full: true });
    const same = full.find((l) => l.step_index === lines[thinkPos].step_index);
    if (same?.thinking) thinking = { ...thinking, text: tail(same.thinking, DETAIL_THINK_CAP) };
  }

  let directory = null;
  try {
    const row = loadSummaries().rows.find((r) => r.id === id);
    directory = (row?.workspaces ?? []).filter((u) => typeof u === "string").map(uriToPath).find(Boolean) ?? null;
  } catch {
    // the detail panel still renders without a directory
  }

  const title =
    summaryTitle(id) ||
    oneLine(lines.find((l) => typeOf(l) === "USER_INPUT")?.content ?? "", 80) ||
    null;

  return {
    sessionId: id,
    fetchedAt: Date.now(),
    title,
    directory,
    diff: null,
    currentTool,
    thinking,
    turns: turns.slice(-5).reverse(),
    tokens,
    errors: errors.slice(-3).reverse(),
    todos: [],
  };
}

// ---------- live conversation (the /conversation.html feed) ----------

export async function messages(id, after) {
  const lines = await loadLines(id);
  const at = parseCursor(after, CURSOR_PREFIX);
  const afterIdx = at?.[0] ?? null;

  let start = 0;
  if (afterIdx == null) {
    start = Math.max(0, lines.length - CONV_TAIL);
  } else {
    start = lines.findIndex((l) => Number(l.step_index) > afterIdx);
    if (start < 0) start = lines.length;
  }
  const end = Math.min(lines.length, start + CONV_TAIL);
  const items = [];
  for (let i = start; i < end; i++) {
    const line = lines[i];
    const next = lines[i + 1];
    for (const item of lineToItems(line, next)) items.push(item);
  }

  // The cursor must be the last record whose items were returned, not the
  // last record in the file: a poll that hits the tail cap resumes in the
  // middle instead of silently skipping the gap.
  const lastSelected = end > start ? lines[end - 1] : null;
  // A cursor past the end is as unusable as a foreign one: fall back to the
  // last record so the tab recovers instead of replaying nothing forever.
  const cursorIdx = Number(lastSelected?.step_index ?? lines[lines.length - 1]?.step_index);
  // Never echo an unusable/foreign cursor back: the tab would replay it
  // forever instead of recovering at the tail.
  const cursor = Number.isFinite(cursorIdx) ? `${CURSOR_PREFIX}:${cursorIdx}` : null;

  const title =
    summaryTitle(id) ||
    oneLine(lines.find((l) => typeOf(l) === "USER_INPUT")?.content ?? "", 80) ||
    null;
  return { title, cursor, items };
}
