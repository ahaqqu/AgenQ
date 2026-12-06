// Pins the transcript fold: tokens, model/thinking split, tool pairing,
// error recovery, and the incremental reader's cursor semantics. Run: bun test
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assignmentFromSystem, cleanUserText, emptyAgg, foldLine, lineToItems,
  mapStepStatus, refreshTranscript, splitModel,
} from "./transcript.mjs";
import { assemble, statusFor } from "./snapshot.mjs";
import { uriToPath } from "./paths.mjs";
import { takeLines } from "./stream.mjs";
import { messages, sessionDetail } from "./detail.mjs";

const line = (o) => ({ created_at: "2026-01-02T03:04:05Z", status: "DONE", source: "MODEL", ...o });
const jsonl = (o) => JSON.stringify(o) + "\n";

test("model ids split their thinking-level suffix", () => {
  expect(splitModel("gemini-4-neon-high")).toEqual({ model: "gemini-4-neon", thinking: "high" });
  expect(splitModel("gemini-4-hydrogen-medium")).toEqual({ model: "gemini-4-hydrogen", thinking: "medium" });
  expect(splitModel("claude-sonnet-4-5")).toEqual({ model: "claude-sonnet-4-5", thinking: null });
  expect(splitModel("")).toEqual({ model: null, thinking: null });
  expect(mapStepStatus("RUNNING")).toBe("running");
  expect(mapStepStatus("DONE")).toBe("completed");
  expect(mapStepStatus("ERROR")).toBe("error");
});

test("a model step folds into board-style input, cache, output and context", () => {
  const agg = emptyAgg();
  foldLine(agg, line({
    step_index: 1, type: "PLANNER_RESPONSE",
    model: "gemini-4-neon-high", input_tokens: 100, cache_read_tokens: 900, output_tokens: 50,
  }));
  expect(agg.requests).toBe(1);
  expect(agg.inputTokens).toBe(1000); // board input includes cache reads
  expect(agg.cacheRead).toBe(900);
  expect(agg.outputTokens).toBe(50);
  expect(agg.maxContext).toBe(1000);
  expect(agg.sparkline).toEqual([1000]);
  expect(agg.model).toBe("gemini-4-neon");
  expect(agg.thinking).toBe("high");
  expect(agg.usageByHour.size).toBe(1);
  expect([...agg.usageByHour.values()][0].provider).toBe("Google");
});

test("tool calls pair with their results in order, last result wins lastTool", () => {
  const agg = emptyAgg();
  foldLine(agg, line({ step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [
    { name: "run_command", args: { CommandLine: "ls" } },
    { name: "read_file", args: { Path: "/x" } },
  ] }));
  expect(agg.lastTool.tool).toBe("read_file");
  expect(agg.pendingTool.entries.length).toBe(2);
  foldLine(agg, line({ step_index: 2, type: "GENERIC", content: "ok\nCommand exited with code 0." }));
  expect(agg.lastTool.tool).toBe("read_file"); // first result belongs to the first call
  foldLine(agg, line({ step_index: 3, type: "GENERIC", content: "contents" }));
  expect(agg.lastTool.tool).toBe("read_file");
  expect(agg.lastTool.status).toBe("completed");
  expect(agg.lastTool.outputBytes).toBe(8);
  expect(agg.pendingTool).toBe(null);
  expect(agg.toolCalls.map((t) => t.status)).toEqual(["completed", "completed"]);
});

test("a failed tool result is an error, and a later success clears it", () => {
  const agg = emptyAgg();
  foldLine(agg, line({ step_index: 1, type: "PLANNER_RESPONSE", input_tokens: 10, output_tokens: 1, tool_calls: [{ name: "write_file", args: {} }] }));
  foldLine(agg, line({ step_index: 2, type: "GENERIC", status: "ERROR", error: "target content not found", content: "boom" }));
  expect(agg.lastError.message).toBe("target content not found");
  expect(agg.lastTool.status).toBe("error");
  const row = { status: "CASCADE_RUN_STATUS_IDLE", lastModified: Date.parse("2026-01-02T03:04:05Z"), killed: false };
  const now = Date.parse("2026-01-02T06:00:00Z");
  expect(statusFor(row, agg, now, true)).toBe("failed");
  foldLine(agg, line({ step_index: 3, type: "PLANNER_RESPONSE", created_at: "2026-01-02T03:05:00Z", input_tokens: 20, output_tokens: 2 }));
  expect(statusFor(row, agg, now, true)).toBe("sleep");
});

test("killed and app-exited sessions use the board's vocabulary", () => {
  const agg = emptyAgg();
  const row = { status: "CASCADE_RUN_STATUS_RUNNING", lastModified: Date.now(), killed: true };
  expect(statusFor(row, agg, Date.now(), true)).toBe("done");
  expect(statusFor(row, agg, Date.now(), false)).toBe("done");
  const idle = { status: "CASCADE_RUN_STATUS_IDLE", lastModified: Date.now() - 60_000, killed: false };
  expect(statusFor(idle, agg, Date.now(), false)).toBe("exited");
  const noActivity = { status: "CASCADE_RUN_STATUS_IDLE", lastModified: null, killed: false };
  expect(statusFor(noActivity, emptyAgg(), Date.now(), false)).toBe("idle");
});

test("a stale RUNNING transcript line sleeps; an ERROR_MESSAGE result is an error", () => {
  const now = Date.parse("2026-01-02T06:00:00Z");
  const agg = emptyAgg();
  agg.lastLineStatus = "RUNNING";
  agg.lastAt = now - 10 * 60_000;
  agg.lastLineAt = now - 10 * 60_000;
  const row = { status: "CASCADE_RUN_STATUS_IDLE", lastModified: now - 10 * 60_000, killed: false };
  expect(statusFor(row, agg, now, true)).toBe("sleep");
  const summaryRunning = { ...row, status: "CASCADE_RUN_STATUS_RUNNING" };
  expect(statusFor(summaryRunning, agg, now, true)).toBe("running");
  const items = lineToItems(
    line({ step_index: 1, type: "PLANNER_RESPONSE", tool_calls: [{ name: "run_command", args: { CommandLine: "ls" } }] }),
    { type: "ERROR_MESSAGE", status: "DONE" },
  );
  expect(items.find((i) => i.kind === "tool").status).toBe("error");
});

test("the shared line splitter bounds an unterminated record", () => {
  const state = { partial: "" };
  const r = takeLines(state, '{"a":1}\n{"unterminated":', { partialMax: 4 });
  expect(r.lines).toEqual(['{"a":1}']);
  expect(r.overflow).toBe(true);
  expect(state.partial).toBe("");
});

test("the transcript reader consumes complete lines only, once", () => {
  const dir = mkdtempSync(join(tmpdir(), "agenq-ag-"));
  const path = join(dir, "transcript.jsonl");
  writeFileSync(path, jsonl(line({ step_index: 1, type: "USER_INPUT", content: "<USER_REQUEST>hello</USER_REQUEST>" })) + '{"step_index":2');
  let entry = refreshTranscript(null, path, { drain: true });
  expect(entry.agg.lines).toBe(1);
  expect(entry.agg.firstUserText).toBe("hello");
  appendFileSync(path, ',"type":"PLANNER_RESPONSE","input_tokens":5,"output_tokens":1}\n');
  entry = refreshTranscript(entry, path, { drain: true });
  expect(entry.agg.lines).toBe(2);
  expect(entry.agg.inputTokens).toBe(5);
  entry = refreshTranscript(entry, path, { drain: true });
  expect(entry.agg.lines).toBe(2); // no byte is consumed twice
});

test("a subagent's manager assignment becomes its prompt and description", () => {
  const sys = (body) => `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=x sender=root priority=high content=${body}\n</SYSTEM_MESSAGE>`;
  expect(assignmentFromSystem(sys("[swarm] new board message #22"))).toBe(null);
  const a = assignmentFromSystem(sys("You have just started. Your assignment (recorded on the board as #22):\n\nReview PR #835."));
  expect(a).toBe("Review PR #835.");
  const agg = emptyAgg();
  foldLine(agg, line({ step_index: 0, type: "SYSTEM_MESSAGE", content: sys("You have just started. Your assignment:\n\nReview PR #835.") }));
  expect(agg.firstUserText).toBe("Review PR #835.");
  const items = lineToItems(line({ step_index: 0, type: "SYSTEM_MESSAGE", content: sys("You have just started. Your assignment:\n\nReview PR #835.") }), null);
  expect(items).toEqual([{ kind: "text", role: "user", text: "Review PR #835.", at: Date.parse("2026-01-02T03:04:05Z") }]);
});

test("conversation items: user envelope stripped, text then thinking then tools", () => {
  const l = line({ step_index: 1, type: "USER_INPUT", content: "<USER_REQUEST>ship it</USER_REQUEST><ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>" });
  expect(lineToItems(l, null)).toEqual([{ kind: "text", role: "user", text: "ship it", at: Date.parse(l.created_at) }]);
  const p = line({ step_index: 2, type: "PLANNER_RESPONSE", status: "DONE", content: "answer", thinking: "hmm", tool_calls: [{ name: "read_file", args: { Path: "/x" } }] });
  const items = lineToItems(p, { status: "ERROR", type: "GENERIC" });
  expect(items.map((i) => i.kind)).toEqual(["text", "think", "tool"]);
  expect(items[2].status).toBe("error"); // result lookahead upgrades the chip
  expect(items[2].input).toContain("/x");
  // a call whose result has not been written yet is running, not completed
  expect(lineToItems(p, null)[2].status).toBe("running");
});

test("window, tree and project rules: worktree children inherit the run's project", () => {
  const now = Date.parse("2026-01-02T12:00:00Z");
  const rows = [
    { id: "root", title: "Run", preview: null, parentId: null, depth: 0, agentName: null, projectId: "p", workspaces: ["file:///home/me/Proj"], lastModified: now, lastUserInputTime: null, status: "CASCADE_RUN_STATUS_RUNNING", killed: false },
    { id: "kid", title: null, preview: null, parentId: "root", depth: 1, agentName: "reviewer", projectId: "p", workspaces: ["file:///home/me/.gemini/antigravity/worktrees/root/w1"], lastModified: now, lastUserInputTime: null, status: "CASCADE_RUN_STATUS_IDLE", killed: false },
    { id: "old", title: "Old", preview: null, parentId: null, depth: 0, agentName: null, projectId: "q", workspaces: ["file:///home/me/Old"], lastModified: now - 48 * 3600_000, lastUserInputTime: null, status: "CASCADE_RUN_STATUS_IDLE", killed: false },
  ];
  const aggregates = new Map([
    ["root", (() => { const a = emptyAgg(); foldLine(a, line({ type: "PLANNER_RESPONSE", input_tokens: 10, cache_read_tokens: 5, output_tokens: 2 })); return a; })()],
    ["kid", (() => { const a = emptyAgg(); foldLine(a, line({ type: "USER_INPUT", content: "review this" })); return a; })()],
  ]);
  const out = assemble({ rows, aggregates, now, appRunning: true });
  const byId = new Map(out.sessions.map((s) => [s.id, s]));
  expect(byId.has("old")).toBe(false);
  expect(byId.get("root").role).toBe(null);
  expect(byId.get("kid").role).toBe("reviewer");
  expect(byId.get("kid").project).toBe("Proj");
  expect(byId.get("kid").directory).toContain("/worktrees/root/w1");
  expect(byId.get("root").children).toEqual(["kid"]);
  expect(byId.get("root").inputTokens).toBe(15);
  expect(out.roots).toEqual(["root"]);
});

test("a path-like conversation id degrades to empty, not a file read", async () => {
  expect(await messages("../../etc/passwd", null)).toEqual({ title: null, cursor: null, items: [] });
  expect((await sessionDetail("../x")).tokens.requests).toBe(0);
});

test("workspace URIs become paths", () => {
  expect(uriToPath("file:///home/me/Proj%20One")).toBe("/home/me/Proj One");
  expect(uriToPath("/already/a/path")).toBe("/already/a/path");
  expect(uriToPath("")).toBe(null);
  expect(cleanUserText("  <USER_REQUEST>x</USER_REQUEST>  ")).toBe("x");
});
