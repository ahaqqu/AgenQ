# Harness data parity — what each harness can and cannot tell AgenQ

AgenQ renders one board from many harnesses, so the same slot on the board
must be fillable by any adapter. They never fill it equally: each harness
leaves different telemetry on disk, and the adapters differ in how much of it
they already surface. This document is the honest ledger of those differences.

Two kinds of difference live here:

- **Inherent** — the harness's telemetry genuinely does not record it. No
  adapter work can recover it; the board cell stays empty for that harness.
- **Recoverable** — the harness records it, but the adapter does not read it
  yet. Split into two tiers below: work that stays inside the current
  contract, and work that adds an optional contract field. Every one of
  these has a "How" sketch; they are candidates, not commitments — each
  needs a review decision before implementation.

The board never renders harness-specific extras: a field the schema doesn't
define is dropped (or listed as recoverable below). That keeps every harness
equal by construction — parity advances by agreeing on a contract change, not
by one harness quietly rendering more.

Statuses were taken from what the sources offer at the time of writing
(zcode `~/.zcode/cli/db/db.sqlite`, hermes `~/.hermes/state.db`, DeepSeek
Harness `~/.dsh/sessions/**/session[.vN].jsonl.zstd` + `/proc/locks`, MiMo
Desktop's `mimocode.db`, OpenCode's `opencode.db`, and Antigravity's
`conversation_summaries.db` + per-conversation `transcript.jsonl`).

## Board slots

| Board slot | ZCode | Hermes | DeepSeek Harness | Verdict |
| --- | --- | --- | --- | --- |
| Session identity + title | `session.title`, `slug` | `sessions.title`, `display_name` | `session/title` events in the session log | **parity** |
| Manager→subagent tree | authoritative parent/child from the agents dir + `session.parent_id` | `parent_session_id` + `model_config` markers (`_delegate_from` → subagent) | each subagent log's own header (`parentSession`, `origin: "subagent"`); the child's `subagent/descriptor` carries mode/label | **inherent difference**: zcode's roles come from profile metadata, DSH's label becomes the task description and `role` stays the generic `subagent`, hermes's branch/reset semantics have no analog. Mapped by design, never faked — and rendered by design too: the board passes whatever role string arrives straight through (a card's badge is the role's own initials), so per-project profile names need no client change |
| Model + thinking level | `model_usage.model_id` + `variant` (latest request) | `sessions.model` + `model_config.reasoning_config` | `request/header.config` of the latest request (`provider`/`model`/`reasoningEffort`) | **parity** |
| Project / directory | `session.directory` (cwd of live proc) | `sessions.cwd` | session header `cwd` | **parity** |
| Request count | `COUNT(model_usage)` | `sessions.api_call_count` | count of `assistant/message` events | **parity** |
| Token totals (in/out/cache) | summed per request row | cumulative on `sessions` + per-task rows | per-message `usage` summed | **parity of value, not of naming**: DSH's `inputTokens` excludes cache reads, so the adapter adds `cacheReadTokens` back to keep the board's "input includes the cached part" semantics (cache hit % stays comparable) |
| Sparkline (tokens/request) | exact per-request `model_usage.input_tokens` | per-task averages (plateau points from `session_model_usage`) | exact per-request `assistant/message.usage` (prompt tokens incl. cache read) | **parity with zcode**; **inherent** for hermes, which stores per-task cumulative sums |
| Context used (maxContext) | exact: `MAX(model_usage.input_tokens)` per request | per-call **average** `input/api_call_count` per task | exact: biggest single-request prompt | **parity with zcode**; hermes's average under-measures a spiky request |
| Context window (the cliff a card measures against) | not recorded | not recorded | recorded per request (`request/context.contextWindow`, e.g. 1M) — **ignored** | **no adapter reports one, by design**: every card measures its fill and draws its sparkline cliff against the same 200k constant (`CTX_LIMIT` in `public/visuals.js`). A real per-model window would put the same fill at opposite ends of the gauge — a 128k model and a 1M model — so the harness may record it and AgenQ drops it |
| Status running/sleep | `model_usage` recency + live `/proc` scan | `session_model_usage.last_seen` / `last_activity_at` recency | event recency, refined by the session's own write lease | **parity** (recency); differs in liveness, next row |
| Liveness / exited | per-directory `/proc` scan of `zcode-cli` processes | not claimed — sessions live in shared gateway/daemon processes | `/proc/locks` matched against each session's `session.lock` inode: DSH holds a kernel `flock` for the life of its write handle and the kernel drops it on process death | **parity with zcode, exact per session**: the harness's own lease is read, not inferred. Still no stop surface (next row) |
| Live duration (⏱ on cards, `live …` in run headers) | `MIN(started_at)` → `MAX(completed_at)` across request rows (+ agents-dir timestamps) | `sessions.started_at` → `last_activity_at` | header `createdAt` → last event time | **parity** — all three fill `firstAt`/`lastAt`; the span is computed client-side |
| Stop action | project-level SIGTERM via `/proc` | none — `hasStop: false` | none — `hasStop: false` (every session lives inside one shared `dsh` process) | **inherent** (deliberate: no safe surface) |
| Done vs failed | per-request `status` / `error_type` in `model_usage` | `ended_at` + `handoff_error` / `compression_failure_error` | `turn/end` reason — `completed`/`aborted`/`blocked`/`max-tokens` are clean endings, `error` and `interrupted` are not (and a turn with no end at all never finished) — plus `llm/retry` failures; an error older than the next successful call or clean turn is dropped as recovered | **inherent difference in granularity**, mapped to the same vocabulary |
| Todos | `todo` table (per session, positioned) | `messages` rows `tool_name='todo'` (latest list per session) | `todo/write` events — latest list **per turn**: DSH's own `todos` projection clears at `turn/start`, and the fold mirrors that, so a new turn shows no plan until the model writes one (matching DSH's UI) | **parity of the slot, not the scope**: zcode and hermes keep a session-lifetime list; DSH's is turn-scoped by its harness |
| Errors shown on card | last `model_usage.error_type/message` | only handoff/compression failures | last failed `turn/end` or `llm/retry` failure (rate limits, auth, transport, bad requests) | **inherent** in source, **parity** in the slot: each harness surfaces its own failure vocabulary |
| Tool ticker / last tool | `tool_usage` table: name, status, exit code, bytes, timing | parsed from transcript `messages` role='tool' rows via `toolResult()` | `tool/call` + `tool/result` events: status, output bytes, and the outcome markers DSH appends to bash results (`[exit code: N]`, `[killed by signal: X]`, `[timed out after Nms]` — a clean exit carries none, and a kill or timeout is reported as an error outcome) | **parity**; zcode's table is the only one that reports a clean exit explicitly |
| Conversation feed (💬) | message×part transcript (exact, ordered by sequence) | `messages` table ordered by row id, tool args recovered via `tool_call_id` pairing | normalized log records, cursor = the log's own event `seq` | **parity**, both cursor-resumable. DSH tool chips are emitted from the result (final status) rather than the call, because the append-only log has no row to update once a call starts; injected user-role notices (workspace instructions, skill catalogs, job notices) are **not** rendered as "you" — only what the human actually sent is |
| Detail panel: current tool + args | from `part` tool rows (args inline) | newest tool result + args recovered via `tool_call_id` probe | newest `tool/call` with its arguments and result status | **parity** |
| Detail panel: thinking | newest `reasoning` part row | `reasoning`/`reasoning_content` columns | `reasoning` content block of the newest assistant message | **parity** |
| Detail panel: diff stats | `summary_additions/deletions/files` | not tracked | not tracked | **inherent** |

## Recoverable with adapter work only (no schema change)

The data already fits the existing snapshot contract; the adapter just
doesn't read it yet. A display change may accompany it, but no new field
crosses the registry boundary.

| What | Harness | Where it sits | How |
| --- | --- | --- | --- |
| Gateway/liveness info | hermes | `gateway_heartbeats` (backend_id, pid, profile, host, last_heartbeat) | could mark a hermes board "gateway alive" — but per-**session** liveness (what the board's `live` needs) is still not derivable, since all sessions share pid(s). Document-only for now |
| End reason | hermes | `sessions.end_reason`, `end_state`-adjacent columns, `rewind_count` | map `ended_at`+`end_reason` into a richer `done` (e.g. tooltip "completed · user exit · 3 rewinds"); pure adapter mapping |
| Session pinning/read state | hermes | `pinned`, `last_read_at`, `hidden` | mostly out of scope for a monitor; listed for completeness |
| Per-call timing | deepseek | `storages/session_projcache/sessions/<id>.json` (`sessionStats`: `llmMs`, `toolMs`, `ttftMs`, `decodeMs`) and each `assistant/message`'s stream chunks | the detail panel's turn rows already carry per-call token counts; time-to-first-token would need the projection store (aggregate) or the stream chunk timeline (per call). Adapter-side only |
| Compaction markers | deepseek | `compaction/start`, `compaction/end`, `compaction/summary` events | a "compacted" row in the ticker/feed would explain a sudden context drop; pure adapter mapping |

## Recoverable with one additive snapshot field

Adapter-side work plus a single optional contract field (additive, optional —
harnesses that can't supply it leave it unset and the UI hides it). Each is
small, but it *is* a contract change, so it lands here for an explicit yes/no.

| What | Harness | Where it sits | How |
| --- | --- | --- | --- |
| Cost per session ($) | hermes today, others by pricing | zcode: not exposed in `model_usage` (only provider totals); hermes: `sessions.estimated_cost_usd`, `actual_cost_usd`, `billing_provider`; deepseek: no cost recorded at all | new optional `costUsd` snapshot field, rendered in the card stats when present. **zcode and DSH have no cost column today**, so hermes-only first |
| Thinking tokens | zcode + deepseek | zcode: `model_usage.reasoning_tokens` (already in detail panel); deepseek: `assistant/message.usage.reasoningTokens` (already in detail panel); hermes: `session_model_usage.reasoning_tokens` | new optional `reasoningTokens` snapshot field, **surfaced on the card stats line** (`th 1.2k`) |
| Git context | zcode + hermes | zcode: `session.path`/project linkage only; hermes: `git_branch`, `git_repo_root`, `git_metadata_generation`; deepseek: nothing | new optional `gitBranch`/`gitRepo` snapshot fields, card tooltip. Hermes-only first; zcode gets it when its telemetry records a branch |
| Activity description | hermes | `sessions.last_activity_description` (human string of what the session last did) | new optional `lastActivity` snapshot field; the Active Now chip uses it only when `lastTool`/todos are empty |
| Goal / objective | deepseek | `goal/change` events and the projection store's `goal` row (objective, phase, rounds) | new optional `goal` snapshot field rendered in the run header; DSH is the only harness with a first-class goal object |

## Recoverable with a contract change

Bigger shapes; each needs a design decision before any adapter starts.

| What | Why it needs contract work | Simple approach sketch |
| --- | --- | --- |
| Exact per-request rows for hermes | hermes has no per-request usage table; the closest is diffing `session_model_usage` between polls | adapter keeps a tiny in-memory "last seen per task" cache and emits a delta series. Statefulness breaks the "stateless per-poll adapter" property — needs a decision (the DSH adapter already keeps an incremental read cursor, so the pattern has precedent) |
| Per-request errors for hermes | transcript rows lack an error marker; failures are only session-level columns | parse `finish_reason` / `tool` results for error signatures; heuristic, flagged as best-effort in the doc |
| Workflow runs (zcode-only tables) | `workflow_run/workflow_activity` are runs of **scripts**, not agent sessions; a new object type on the board | defer until a real use case; would need a new top-level `workflows` section in the snapshot |
| Subagent team/task events (deepseek) | `team/task`, `team/member`, `team/message/*` describe multi-agent coordination DSH is starting to record; they are not sessions | defer until a real DSH run uses them; a "team" strip would need its own snapshot section |
| Session targets/objectives | `session_target` (objective, budget, tokens_used) is not per-agent | could become a board-level "objectives" strip; needs UI design |

## Deliberately not read

Telemetry that exists but AgenQ will not touch, to keep the board read-only
and the adapter surface small. Listed so the decision is on the record, not
accidental.

- **hermes `messages_fts*`** (full-text index) — a search-quality feature, not
  board data; reading it couples AgenQ to hermes's index build.
- **zcode `permission`, `local_setting`, `input_history`, `session_input`** —
  local user state and approvals; not mission-control data.
- **deepseek `settings.yaml`, `.credentials.yaml`, `.env`, `profiles/`** —
  user configuration and secrets, never board data.
- **deepseek `storages/session_projcache.json` and
  `storages/session_projcache/sessions/<id>.json`** — a projection cache the
  harness rebuilds from the same event logs AgenQ already reads; the logs are
  the source of truth (measured: the live session's checkpoint lags its log by
  several events), and reading both would double-count. It keeps no
  per-request history, so it cannot feed the sparkline at all. The only thing
  it holds that the logs don't is aggregate timing (listed as recoverable
  above).
- **An unrecognized deepseek log generation** — the adapter folds v0–v4 and
  skips a session whose header names a newer format, reporting it in
  `warnings`, rather than reading a future vocabulary under today's names. A
  damaged frame inside an otherwise readable log is dropped the same way: the
  events after it are still folded, because one bad frame must not silence
  the rest of a session.
- **All adapters: anything that would require writing to the harness's telemetry** —
  AgenQ is read-only (`mode=ro`, fresh connection per poll, read-only file
  reads) by architecture.

## MiMo Desktop (MiMoCode)

| Board slot | Source | Notes |
|---|---|---|
| Token totals (in/out/cache) | per-assistant-message `data.tokens` summed | wire `input` excludes cache reads; adapter reports `inputTokens = input + cache.read` (DSH parity) |
| Sparkline (tokens/request) | exact per-request prompt (`input + cache.read`) | **parity with zcode** |
| Context used (maxContext) | exact: biggest single-request prompt | **parity with zcode** |
| Context window | not recorded | no adapter reports one — the same 200k cliff as every other card |
| Request count | count of assistant messages carrying `tokens` | **parity** |
| Done vs failed | `actor_registry.status` / message `finish` | `stop`/`tool-calls`/`length` are clean; other finishes mark failure |
| Tool ticker | `part` rows with `type: "tool"` | status from `state.status`, bytes from `state.output` |
| Subagent tree | `actor_registry.parent_actor_id` | non-main actors become child cards `sessionId/actorId` |
| Thinking tokens | `tokens.reasoning` | rolled into detail turn rows; card stats can surface `reasoningTokens` |
| Cost | `message.data.cost` | often 0 on local/desktop providers |

## OpenCode

| Board slot | Source | Notes |
|---|---|---|
| Token totals (in/out/cache) | cumulative `session_v2.tokens_*` | wire `input` excludes cache reads; adapter reports `inputTokens = input + cache.read` (DSH parity). Totals come from the row, not from summing messages, so a card's numbers do not depend on how many rows one poll walked |
| Sparkline (tokens/request) | exact per-request prompt (`input + cache.read`) of the newest 120 assistant rows | **parity with zcode in value**; reads are index-bounded — a full payload scan per poll cost half a second on a live session |
| Context used (maxContext) | biggest single-request prompt **inside that same 120-row window** | **deliberate difference**: the gauge and the chart measure the same points, and after a compaction it reports the current fill rather than a peak the context no longer holds. An all-time peak would mean a full payload scan every poll |
| Context window | not read — `kv` → `models-dev:catalog` → `models[<id>].limit.context` holds it (1M for muse-spark) | **deliberately dropped**: no adapter reports a window, so this card draws the same 200k cliff as every other |
| Request count | index-only count of `type='assistant'` rows | **parity**; an in-flight turn counts as a request (rows carrying `tokens` differ by 0–1) |
| Status running/sleep | `session_v2.time_updated` recency (5 min), same rule as the other adapters | **inherent**: opencode runs every session inside one process and records no per-session lease, pid or lock, so liveness can only be inferred |
| Done vs failed | newest assistant `data.error` inside that window, cleared by any newer successful request | **inherent difference in granularity**: rate limits and provider timeouts are surfaced verbatim. `session_v2.idle_outcome` is deliberately *not* read — it records how an old idle turn ended, not the run's standing (a session carrying it was still alive and healthy) |
| Tool ticker / last tool | tool blocks in `session_message.data.content` | status from `state.status` (`completed` → `ok`, `error` → `error`), bytes from `state.content` (string or list) falling back to `metadata.output`, exit code from `state.metadata.exit` |
| Subagent tree | `session_v2.parent_id` + the `agent` column | roles are opencode's own agents (`explore`, `general`, `plan` …). A root carries no role and reads as "main"; the subagent's title becomes its task description |
| Todos | `todo` table | written in the same event as the model's `todowrite` call — every session that ever called `todowrite` has rows here, so the table is the projection (measured: the table's last write follows the last `todowrite` by five seconds) |
| Thinking | reasoning blocks carrying readable text | **inherent**: opencode also stores encrypted reasoning (`reasoningEncryptedContent`), which has no text to show |
| Diff summary | `summary_additions` / `summary_deletions` / `summary_files` on the session row | fills the detail panel's diff slot (0 when the harness records none) |
| Live conversation | `session_message` ordered by `seq`, cursor `s:<seq>` | **parity**; `system`, `idle`, `compaction` and `synthetic` rows are harness plumbing (instruction notices, shell echoes) and are not rendered as chat |
| Stop action | none — `hasStop: false` | **inherent** (deliberate): one opencode process owns every session |
| Pre-v2 data dirs | not read | a dir without `session_v2` is a different product version whose `session_message` table means something else; skipped whole rather than misread |

## Antigravity

| Board slot | Source | Notes |
|---|---|---|
| Session identity + title | `conversation_summaries.title` / `preview`; the subagent fallback is `agent_name` | **parity** |
| Manager→subagent tree | `parent_conversation_id` + `nesting_depth` + `agent_name` | a root carries no role and reads as "main"; `agent_name` is the card's role (the swarm's own names: `reviewer`, `p4-design`, …). A worktree child keeps its own directory but inherits the root run's project |
| Model + thinking level | `transcript.jsonl` model id on each `PLANNER_RESPONSE`, e.g. `gemini-4-neon-high` | the suffix becomes the card's `[high]`/`[medium]`/`[low]`; the model field keeps the base id. The model can change mid-conversation, so the latest model step wins |
| Project / directory | `workspace_uris` (JSON array of `file://` URIs) | first URI → directory; the root conversation's workspace basename → project. `~/.gemini/antigravity/worktrees/<root>/…` children inherit the root project |
| Request count | count of `PLANNER_RESPONSE` records carrying `input_tokens`/`output_tokens` | **parity** |
| Token totals (in/out/cache) | summed per model step | the wire has `input_tokens` (uncached) + `cache_read_tokens` + `output_tokens`; the board reports input = input + cache-read so cache-hit% is comparable. The transcript has no cache-write or thinking-token split, so `cacheCreate`/`reasoningTokens` are 0 |
| Sparkline (tokens/request) | exact per-request prompt (`input_tokens + cache_read_tokens`) | **parity with zcode** |
| Context used (maxContext) | exact: biggest single-request prompt | **parity with zcode**. Antigravity models in this install report a 512k window; the card still draws the board's shared 200k cliff by design |
| Context window | not read — the IDE's trajectory DB carries `max_context_tokens` | **deliberately dropped** for the same reason as every other adapter: cards measure against one 200k constant |
| Status running/sleep | `conversation_summaries.status` (`CASCADE_RUN_STATUS_RUNNING`/`IDLE`) + transcript recency (5 min) | **parity**; a `RUNNING` summary is authoritative even when its last timestamp is older, otherwise the 5-minute recency of the transcript/summary decides. A `RUNNING` last step is just the latest activity; it is not a separate override |
| Liveness / exited | `/proc` scan for the `antigravity` Electron process | **inherent limitation**: liveness is per install, not per conversation. With the app alive `live` is `null` (unknown); with no app process every running/sleeping conversation reads `exited`. There is no per-conversation lock, pid or lease to read |
| Live duration | first transcript step → last transcript step (summary timestamps as fallback) | **parity** — `firstAt`/`lastAt`, computed client-side |
| Stop action | none — `hasStop: false` | **inherent** (deliberate): conversations live inside the Electron app |
| Done vs failed | newest `ERROR`/`INVALID` tool result or `ERROR_MESSAGE` step, cleared by a later successful model step (step-index order, because timestamps have second precision) | **parity**; a recovered quota error stops being a standing failure |
| Tool ticker / last tool | `tool_calls` on `PLANNER_RESPONSE`, paired in order with the following `GENERIC`/`ERROR_MESSAGE` result | status and output bytes come from the result; exit code is parsed from `Command exited with code N.` when present. A pending result shows `running` |
| Todos | none — the transcript has no todo/plan record | **recoverable, not read**: the protobuf trajectory has plan step types and `brain/` holds plan artifacts; neither is a stable board source today, so the cell stays empty rather than inventing tasks |
| Thinking | `thinking` on `PLANNER_RESPONSE` | **parity**; display-sized `transcript.jsonl` truncates long blocks (`truncated_fields`), and the detail panel re-reads `transcript_full.jsonl` only for that latest block |
| Diff summary | not read | **recoverable**: the IDE's trajectory stores file-change steps, but the transcript has no addition/deletion totals; the detail panel's diff slot stays hidden |
| Live conversation | `transcript.jsonl` ordered by `step_index`, cursor `a:<step_index>` | **parity**; user prompts are unwrapped from `<USER_REQUEST>…</USER_REQUEST>`, the manager's assignment (`SYSTEM_MESSAGE`) is shown as the subagent's first task prompt, other `SYSTEM_MESSAGE`/`CHECKPOINT`/tool-result records are not rendered as chat, and tool chips carry the call arguments. First load is the last 400 steps; the cursor is the last record actually returned, so a capped poll resumes without a gap |
| Subagent descriptions | the manager's `SYSTEM_MESSAGE` assignment (or the first `USER_INPUT` step), one line | the parent's assignment becomes the card's description; the role badge comes from `agent_name` |
| Archived/deleted conversations | deleted is gone; there is no archive flag | the summary index and transcript are independent files, and both are read from disk |

Antigravity's **protobuf trajectory** (`conversations/<id>.db`) is deliberately
not read: the IDL carries richer metadata, but it is version-coupled and the
IDE's own JSONL transcript already has the board's vocabulary. The summary DB
is the only SQLite file opened; a failed read-only open is retried against a
staged copy, never against the live file with writes.
