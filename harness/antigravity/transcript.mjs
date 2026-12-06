// Antigravity's own trace log, folded into the board's vocabulary.
//
// Every conversation gets a plain JSONL file at
//   <brain>/<conversation-id>/.system_generated/logs/transcript.jsonl
// with one record per step: the user prompt, each model response (model id,
// input/cache-read/output tokens, thinking, tool calls), and each tool result
// or error. That is the IDE's own display-sized projection — no protobuf and
// no per-conversation SQLite needed for usage or chat — so the adapter folds
// this one stream and takes only the session list/tree from
// conversation_summaries.db.
//
// `refreshTranscript` is incremental: it remembers the inode and byte offset
// and reads only what was appended, so the board's 1.5s poll costs the new
// lines, not the history.
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import {
  CONV_INPUT_CAP, CONV_TEXT_CAP, CONV_THINK_CAP,
  head, localHourStart, tail,
} from "../lib.mjs";
import { takeLines } from "./stream.mjs";

const SPARK_MAX = 120;
const TICKER_KEEP = 60;
const READ_CHUNK = 4 * 1024 * 1024;

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const typeOf = (line) => String(line?.type ?? "").toUpperCase();

const isoMs = (v) => {
  const ms = Date.parse(v ?? "");
  return Number.isFinite(ms) ? ms : null;
};

/** Token/status vocabulary used by the board. */
export function mapStepStatus(status) {
  switch (String(status ?? "").toUpperCase()) {
    case "RUNNING":
      return "running";
    case "DONE":
      return "completed";
    case "ERROR":
    case "INVALID":
      return "error";
    case "CANCELLED":
    case "CANCELED":
      return "cancelled";
    default:
      return "pending";
  }
}

/** Antigravity model ids carry the thinking level as a suffix:
 *  gemini-4-neon-high → model "gemini-4-neon", thinking "high". */
export function splitModel(raw) {
  const s = String(raw ?? "").trim();
  const m = /^(.*?)-(high|medium|low)$/i.exec(s);
  return m
    ? { model: m[1], thinking: m[2].toLowerCase() }
    : { model: s || null, thinking: null };
}

export function providerFor(model) {
  const m = String(model ?? "").toLowerCase();
  if (!m) return null;
  if (m.includes("gemini")) return "Google";
  if (m.includes("claude")) return "Anthropic";
  if (/^(gpt|o[1-9])(?:[-.]|$)/.test(m)) return "OpenAI";
  return null;
}

/** User turns are wrapped in Antigravity's prompt envelope; the IDE shows
 *  the inside, so the feed does too. */
export function cleanUserText(s) {
  let t = String(s ?? "");
  const request = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(t);
  if (request) t = request[1];
  t = t.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "");
  t = t.replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "");
  return t.trim();
}

/** Error payloads are usually a string, but some step kinds attach an
 *  object; never let an object stringify to "[object Object]". */
export function errorText(line) {
  const err = line?.error;
  if (typeof err === "string") return err;
  if (err && typeof err === "object") {
    if (typeof err.message === "string") return err.message;
    try {
      return JSON.stringify(err);
    } catch {
      return "";
    }
  }
  return String(line?.content ?? "");
}

/** A dispatched subagent receives its task in a SYSTEM_MESSAGE from the
 *  manager, not a USER_INPUT step. Pull the assignment out so the card and
 *  the conversation have the task instead of starting mid-thought. */
export function assignmentFromSystem(content) {
  const text = String(content ?? "");
  const block = /<SYSTEM_MESSAGE>\s*\[Message\]([\s\S]*?)<\/SYSTEM_MESSAGE>/i.exec(text)?.[1] ?? "";
  if (!block) return null;
  const m = /\bcontent=([\s\S]*)$/.exec(block);
  let body = (m ? m[1] : block).trim();
  if (!body || body.startsWith("[swarm]")) return null;
  if (!/your assignment/i.test(body)) return null;
  body = body.replace(/^You have just started\.[\s\S]*?:\s*/i, "").trim();
  return body || null;
}

/** First non-empty line, whitespace collapsed — for error chips and the
 *  one-line description under a subagent card. */
export function oneLine(s, cap = 240) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > cap ? t.slice(0, cap - 1) + "…" : t;
}

export function emptyAgg() {
  return {
    lines: 0,
    parseErrors: 0,
    firstAt: null,
    lastAt: null,
    lastLineStatus: null,
    lastLineAt: null,
    lastSuccessStep: null,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    reasoningTokens: 0,
    maxContext: 0,
    sparkline: [],
    model: null,
    thinking: null,
    lastTool: null,
    lastError: null,
    lastSuccessAt: null,
    firstUserText: null,
    toolCalls: [],
    usageByHour: new Map(),
    pendingTool: null,
  };
}

function addUsage(agg, at, model, input, cacheRead, output) {
  const prompt = input + cacheRead;
  agg.requests++;
  agg.inputTokens += prompt;
  agg.outputTokens += output;
  agg.cacheRead += cacheRead;
  if (prompt > agg.maxContext) agg.maxContext = prompt;
  agg.sparkline.push(prompt);
  if (agg.sparkline.length > SPARK_MAX) agg.sparkline.splice(0, agg.sparkline.length - SPARK_MAX);
  if (at != null) {
    const provider = providerFor(model);
    const key = `${localHourStart(at)}|${model ?? ""}|${provider ?? ""}`;
    const row = agg.usageByHour.get(key);
    if (row) {
      row.requests += 1;
      row.inputTokens += prompt;
      row.outputTokens += output;
      row.cacheRead += cacheRead;
    } else {
      agg.usageByHour.set(key, {
        at: localHourStart(at),
        provider,
        model: model ?? null,
        requests: 1,
        inputTokens: prompt,
        outputTokens: output,
        cacheRead,
        cacheCreate: 0,
      });
    }
  }
}

function noteError(agg, line, at) {
  const text = oneLine(errorText(line), 200);
  if (!text) return;
  const step = Number(line.step_index);
  agg.lastError = {
    type: line.type === "ERROR_MESSAGE" ? "error_message" : "tool_error",
    message: text,
    at,
    step: Number.isFinite(step) ? step : null,
  };
}

/** Fold one transcript record into an aggregate. Pure: the reader and the
 *  tests both drive this with plain objects. */
export function foldLine(agg, line) {
  if (!line || typeof line !== "object") return agg;
  agg.lines++;
  const at = isoMs(line.created_at);
  if (at != null) {
    if (agg.firstAt == null || at < agg.firstAt) agg.firstAt = at;
    if (agg.lastAt == null || at > agg.lastAt) agg.lastAt = at;
    agg.lastLineAt = at;
  }
  const status = String(line.status ?? "").toUpperCase();
  if (status) agg.lastLineStatus = status;
  const type = String(line.type ?? "").toUpperCase();

  if (type === "USER_INPUT") {
    if (agg.firstUserText == null) {
      const text = cleanUserText(line.content);
      if (text) agg.firstUserText = oneLine(text, 400);
    }
  } else if (type === "SYSTEM_MESSAGE") {
    if (agg.firstUserText == null) {
      const assignment = assignmentFromSystem(line.content);
      if (assignment) agg.firstUserText = oneLine(assignment, 400);
    }
  } else if (type === "PLANNER_RESPONSE") {
    const hasUsage =
      line.input_tokens != null || line.output_tokens != null || line.cache_read_tokens != null;
    if (line.model) {
      const m = splitModel(line.model);
      if (m.model) agg.model = m.model;
      if (m.thinking) agg.thinking = m.thinking;
    }
    if (hasUsage) {
      addUsage(
        agg,
        at,
        splitModel(line.model).model,
        num(line.input_tokens),
        num(line.cache_read_tokens),
        num(line.output_tokens),
      );
      const step = Number(line.step_index);
      if (status === "DONE" && at != null && (agg.lastSuccessAt == null || at >= agg.lastSuccessAt)) {
        agg.lastSuccessAt = at;
        if (Number.isFinite(step) && (agg.lastSuccessStep == null || step > agg.lastSuccessStep)) {
          agg.lastSuccessStep = step;
        }
      }
    }
    const calls = Array.isArray(line.tool_calls) ? line.tool_calls : [];
    if (calls.length) {
      const entries = [];
      for (const c of calls) {
        const name = String(c?.name ?? "").trim();
        if (!name) continue;
        const entry = { tool: name, status: mapStepStatus(status), at, outputBytes: null };
        entries.push(entry);
        agg.toolCalls.push(entry);
      }
      if (agg.toolCalls.length > TICKER_KEEP) {
        agg.toolCalls.splice(0, agg.toolCalls.length - TICKER_KEEP);
      }
      if (entries.length) {
        agg.pendingTool = { at, entries, next: 0 };
        const last = entries[entries.length - 1];
        agg.lastTool = { ...last };
      }
    }
    if (status === "ERROR" || status === "INVALID") noteError(agg, line, at);
  } else if (type === "GENERIC" || type === "ERROR_MESSAGE") {
    const resultStatus =
      status === "ERROR" || status === "INVALID" || type === "ERROR_MESSAGE"
        ? "error"
        : status === "RUNNING"
          ? "running"
          : "completed";
    const pending = agg.pendingTool;
    if (pending && pending.next < pending.entries.length) {
      const entry = pending.entries[pending.next++];
      entry.status = resultStatus;
      const resultText = String(line.content ?? "");
      entry.outputBytes = Buffer.byteLength(resultText, "utf8");
      const exit = /Command exited with code (-?\d+)/.exec(resultText);
      if (exit) entry.exitCode = Number(exit[1]);
      if (agg.lastTool && agg.lastTool.at === entry.at && agg.lastTool.tool === entry.tool) {
        agg.lastTool = { ...entry };
      }
      if (pending.next >= pending.entries.length) agg.pendingTool = null;
    }
    if (status === "ERROR" || status === "INVALID" || type === "ERROR_MESSAGE") {
      noteError(agg, line, at);
    }
  }
  return agg;
}

/** Read the new bytes of a transcript and fold every complete line.
 *  Returns the same entry for chaining. Missing files are not an error: the
 *  conversation simply has no steps yet. */
export function refreshTranscript(entry, path, { drain = false } = {}) {
  if (!entry) {
    entry = { agg: emptyAgg(), ino: null, offset: 0, partial: "", decoder: new StringDecoder("utf8") };
  }
  let st;
  try {
    st = statSync(path);
  } catch {
    return entry;
  }
  if (entry.ino !== st.ino || st.size < entry.offset) {
    // replaced, truncated or first read: the old byte offsets are meaningless
    entry.agg = emptyAgg();
    entry.ino = st.ino;
    entry.offset = 0;
    entry.partial = "";
    entry.decoder = new StringDecoder("utf8");
  }
  if (st.size === entry.offset) return entry;

  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    return entry;
  }
  try {
    do {
      const want = Math.min(READ_CHUNK, st.size - entry.offset);
      if (want <= 0) break;
      const buf = Buffer.allocUnsafe(want);
      let got = 0;
      while (got < want) {
        const n = readSync(fd, buf, got, want - got, entry.offset + got);
        if (!n) break;
        got += n;
      }
      if (!got) break;
      entry.offset += got;
      consume(entry, entry.decoder.write(buf.subarray(0, got)));
    } while (drain && entry.offset < st.size);
  } finally {
    closeSync(fd);
  }
  return entry;
}

/** Fold already-parsed transcript records; the pure half of the reader. */
export function foldLines(agg, lines) {
  for (const line of lines) foldLine(agg, line);
  return agg;
}

function consume(entry, text) {
  if (!text) return;
  const { lines, overflow } = takeLines(entry, text);
  if (overflow) entry.agg.parseErrors++;
  const parsed = [];
  for (const s of lines) {
    try {
      parsed.push(JSON.parse(s));
    } catch {
      entry.agg.parseErrors++;
    }
  }
  foldLines(entry.agg, parsed);
}

/** One transcript record → conversation-feed items. `next` is the following
 *  record, used only to upgrade a just-finished tool call to "error" when its
 *  result line failed. */
export function lineToItems(line, next) {
  const at = isoMs(line.created_at);
  const type = String(line.type ?? "").toUpperCase();
  const out = [];
  if (type === "USER_INPUT") {
    const text = cleanUserText(line.content);
    if (text.trim()) out.push({ kind: "text", role: "user", text: head(text, CONV_TEXT_CAP), at });
  } else if (type === "SYSTEM_MESSAGE") {
    // The manager's assignment is the subagent's real first turn; show it
    // where every other harness shows the injected task prompt.
    const assignment = assignmentFromSystem(line.content);
    if (assignment) out.push({ kind: "text", role: "user", text: head(assignment, CONV_TEXT_CAP), at });
  } else if (type === "PLANNER_RESPONSE") {
    const text = String(line.content ?? "");
    if (text.trim()) out.push({ kind: "text", role: "assistant", text: head(text, CONV_TEXT_CAP), at });
    const think = String(line.thinking ?? "");
    if (think.trim()) out.push({ kind: "think", role: "assistant", text: tail(think, CONV_THINK_CAP), at });
    // The model step is DONE as soon as it composes a call; the call itself
    // is still running until its result record follows. Only a result turns
    // the chip into completed/error, otherwise it stays running.
    let status = "running";
    if (next && (typeOf(next) === "GENERIC" || typeOf(next) === "ERROR_MESSAGE")) {
      status =
        typeOf(next) === "ERROR_MESSAGE" || next.status === "ERROR" || next.status === "INVALID"
          ? "error"
          : mapStepStatus(next.status);
    }
    for (const c of Array.isArray(line.tool_calls) ? line.tool_calls : []) {
      const name = String(c?.name ?? "").trim();
      if (!name) continue;
      out.push({
        kind: "tool",
        role: "assistant",
        tool: name,
        input: head(JSON.stringify(c?.args ?? {}), CONV_INPUT_CAP),
        status,
        at,
      });
    }
  }
  return out;
}
