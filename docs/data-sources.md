# Data sources — every file AgenQ reads

AgenQ is harness-agnostic: any tool that runs AI coding sessions can appear on
the board by mounting a **harness adapter**. ZCode, Hermes, DeepSeek Harness, MiMo Desktop, OpenCode and Antigravity ship adapters; others plug in the same way — see
[`harness/README.md`](../harness/README.md) for the adapter contract.

The registry namespaces every session id by harness (`zcode:sess_…`,
`hermes:2026…`, `mimocode:ses_…`, `deepseek:session-…`, `opencode:ses_…`,
`antigravity:<conversation-uuid>`), merges all harnesses into one board, and
routes the lazy per-session endpoints to the harness that owns the id. Every
board item carries a harness origin mark (boxed first letter of the harness id
in a per-harness accent color — a blue Z, an orange H, a violet D, a green A;
unknown
harnesses get a stable hue hashed from their id), so a growing set of harnesses
stays readable without ever splitting the board.

Adapters can only surface what a harness's telemetry records — and they record
different things. [harness-data-parity.md](harness-data-parity.md) is the
honest ledger: what each board slot maps to per harness, what is inherently
unknowable, what is recoverable with adapter work, and what AgenQ deliberately
does not read.

Each harness below lists only the files its own adapter reads.

## ZCode

| Source | Used for |
|---|---|
| `~/.zcode/cli/db/db.sqlite` (`model_usage`, `tool_usage`, `todo`, `session`) | token heartbeats, sparklines, tool ticker, todo lists, session titles |
| `~/.zcode/cli/db/db.sqlite` (`part`, `model_usage`) — read lazily per click | the Active Now detail panel: tool arguments and thinking text (`part`), turn timings and the token breakdown (`model_usage`) |
| `~/.zcode/cli/db/db.sqlite` (`message`, `part`) — read lazily per poll | the live conversation tab: message roles and sequence (`message`), text/reasoning/tool parts (`part`) |
| `~/.zcode/cli/agents/<parent>/agent_*/metadata.json` | the manager→subagent tree, role profiles, status, failures |

`session_task_link` in the ZCode DB belongs to ZCode's (currently unused)
workflow framework — the real parent/child links live in the agents-dir
metadata files.

## Hermes

| Source | Used for |
|---|---|
| `~/.hermes/state.db` (`sessions`, `session_model_usage`, `messages`) | session titles, model + reasoning effort, token totals, per-task heartbeats/sparklines, tool trail, todo lists, delegate-subagent tree |
| `~/.hermes/state.db` (`messages`, `session_model_usage`) — read lazily per click/poll | the detail panel and live conversation: tool call arguments + results, thinking text, per-task token breakdowns |

Hermes delegate subagents are read from `sessions.parent_session_id` filtered
to `_delegate_from` markers in `model_config` (branch/reset/compression children
of the same table are excluded by their own markers).

## DeepSeek Harness

| Source | Used for |
|---|---|
| `~/.dsh/sessions/<project>/<session-id>/session[.vN].jsonl.zstd` | session titles, model + reasoning effort, the model's real context window, per-request token sparklines and totals, todos, the tool trail, the manager→subagent tree (`parentSession` in each subagent's header), failed turn ends and model retries |
| the same DSH event logs — one session at a time, lazily per click/poll | the detail panel (current tool with arguments, latest thinking, per-call usage rows, errors) and the live conversation (user messages, assistant text, collapsed thinking, tool chips with their final status) |
| `~/.dsh/storages/workspace.json` | the archived-session filter — a session its owner put away stays off the board |
| `/proc/locks` matched against each `session.lock` inode | per-session liveness: DSH holds a kernel `flock` while a session is attached to a live process, so a card can say *running/sleep* versus *done/exited* instead of guessing from recency |

DSH sessions are found by walking `~/.dsh/sessions/`; each log is written as a
stream of small independent Zstandard frames, so the adapter decodes only the
frames appended since the previous poll and skips logs untouched inside the
window entirely — a session outside the window contributes nothing but its
header, and only when a kept session names it as its parent. The adapter reads
generations v0–v4 and skips a log whose header names a newer format (with a
board warning) rather than folding it under the wrong vocabulary; if a
committed frame is damaged, it drops that frame, keeps every event after it and
reports the damage in `warnings` — one bad frame never silences the rest of a
session.


## MiMo Desktop (MiMoCode)

| Source | Used for |
|---|---|
| `~/.local/share/mimocode/mimocode.db` (`session`, `message`, `part`, `actor_registry`, `todo`, `project`) | session titles and project directories, per-request token sparklines and totals (assistant `message.data.tokens` + matching `step-finish` parts), the manager to actor subagent tree, todo lists, the tool trail |
| the same DB — `part` and `message` one session at a time, lazily per click/poll | the detail panel (current tool with arguments, latest thinking, per-call usage rows) and the live conversation (user/assistant text, collapsed thinking, tool chips with their final status) |

MiMo Desktop's embedded MiMoCode engine writes a single trajectory SQLite DB.
On Linux/macOS it lives at `~/.local/share/mimocode/mimocode.db`. When AgenQ
runs in **WSL** against a Windows install, the same file is under
`/mnt/c/Users/<user>/.local/share/mimocode/mimocode.db`; the adapter
auto-discovers `/mnt/*/Users/*/` candidates and can be pinned with
`--mimocode-db` or `MIMOCODE_DB`. Because SQLite WAL over a `/mnt` 9p mount
routinely raises disk I/O errors, the adapter stages `mimocode.db` + `-wal` +
`-shm` into a local cache (`--mimocode-cache`, default `/tmp/agenq-mimocode`)
and opens that copy read-only each poll.

Token wire shape on assistant messages (Anthropic-style): `{ input, output,
reasoning, cache: { read, write } }` where `input` **excludes** cache reads.
The board reports `inputTokens = input + cache.read` so cache-hit% stays
comparable with the other harnesses (see `usageFromTokens` in `harness/lib.mjs`).
Archived sessions (`session.time_archived`) are excluded, matching the board.

## OpenCode

| Source | Used for |
|---|---|
| `~/.local/share/opencode/opencode.db` (`session_v2`, `project`) | session titles and project directories, the manager→subagent tree (`parent_id`), cumulative token totals (`tokens_*`), archived filter (`time_archived`), heartbeat (`time_updated`), the diff summary (`summary_*`) |
| the same DB (`session_message`, `todo`) | per-request token sparklines and request counts, the run's standing error, todo lists, the tool trail |
| the same DB — one session at a time, lazily per click/poll | the detail panel (current tool with arguments, latest thinking, newest turn rows, errors) and the live conversation (user/assistant text, collapsed thinking, tool chips with their final status) |

OpenCode keeps every session in one SQLite DB at
`~/.local/share/opencode/opencode.db`. On Linux/macOS that path is read
in place; when AgenQ runs in **WSL** against a Windows install the same file
is under `/mnt/c/Users/<user>/.local/share/opencode/opencode.db`, and the
adapter auto-discovers `/mnt/*/Users/*/` candidates (plus `OPENCODE_DB` /
`--opencode-db` to pin paths). Every OpenCode install found is mounted, so a
native and a Windows install both appear on one board.

Because SQLite WAL will not read over a `/mnt` 9p mount — a normal read-only
open fails with *disk I/O error*, and `immutable=1` opens only the
checkpointed main file and silently trails the live session — the adapter
keeps a **local staged copy**. It copies `opencode.db` + `-wal` once, then
refreshes only the `-wal` (a fixed-size ring, a few hundred ms) whenever it
moves; when the main file itself changes (opencode checkpoints every few
minutes) a whole new generation is built in the background and swapped in, so
the board never stalls on a full copy. Copy destination is
`--opencode-cache` (default `/tmp/agenq-opencode`).

Reads are index-bounded on purpose: the newest 120 assistant rows per
session feed the sparkline, the context peak and the standing error, and
request counts come from an index-only `type='assistant'` count — a naive
"every row with tokens" pass would stream a session's whole payload (file
contents included) on every 1.5s poll.

Token wire shape on assistant messages: `{ input, output, reasoning,
cache: { read, write } }` where `input` **excludes** cache reads. The board
reports `inputTokens = input + cache.read` so cache-hit% stays comparable
with the other harnesses (see `usageFromTokens` in `harness/lib.mjs`). Totals come
from the session row's own `tokens_*` counters. Archived sessions
(`session_v2.time_archived`) are excluded, matching the board.

Only the **post-v2** schema (`session_v2` + `session_message`) is read. A
data dir written by a pre-v2 OpenCode is a different product version — its
`session_message` table still means agent/model-switched notices there, not
conversation — so it is skipped rather than misread; open that install once
with a current OpenCode and its history migrates in.

## Antigravity

| Source | Used for |
|---|---|
| `~/.gemini/antigravity/conversation_summaries.db` (`conversation_summaries`, `conversation_parents`) | the conversation list, titles, workspace URIs, run status, `killed`/`not_fully_idle` flags, and the manager→subagent tree (`parent_conversation_id`, `nesting_depth`, `agent_name`) |
| `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript.jsonl` | per-step user prompts, assistant text, thinking, tool calls and results, model id, input/cache-read/output token counts and timestamps — the board, detail panel, live conversation and stats |
| the same transcript — read lazily per click/poll | the detail panel (latest tool + arguments, thinking, turn usage) and the live conversation (text, thinking, tool chips); only a conversation a user opens is parsed into records |
| `…/logs/transcript_full.jsonl` | one latest thinking block when the display-sized `transcript.jsonl` marks it truncated |

Antigravity keeps a small SQLite **summary index** beside one plain JSONL
**transcript per conversation**. The transcript is the IDE's own display-sized
projection and already carries the token counts and tool records the board
needs, so the adapter deliberately does **not** open the protobuf
`conversations/<id>.db` trajectories. It folds only the bytes appended since
the last poll, and the aggregate is cached per conversation in a bounded LRU.

The summary DB is opened read-only. When that fails — a WAL header with no
`-shm` sidecar, a sandbox denial, a half-written file — the adapter stages a
private copy of the DB with its `-wal`/`-shm` in a fresh 0700 `mkdtemp`
directory under `--antigravity-cache` (default `$XDG_CACHE_HOME/agenq/antigravity`,
else `~/.cache/agenq/antigravity`) and opens the copy read-write so SQLite can
recover the log. The native path stays the default.

Token wire shape in the transcript: `input_tokens` excludes cache reads,
`cache_read_tokens` is separate, and `output_tokens` is the IDE's reported
output count (the transcript has no separate thinking-token field). The
board reports `inputTokens = input_tokens + cache_read_tokens`, so cache-hit%
stays comparable with the other harnesses; the transcript does not break out
cache-write or thinking tokens, so those columns are 0 for Antigravity.
Workspace URIs become the card's directory and the root workspace's basename
becomes the project; a swarm worktree under
`~/.gemini/antigravity/worktrees/<root>/…` inherits the root run's project.

A dispatched subagent's task is delivered as a `SYSTEM_MESSAGE` from its
manager, not a `USER_INPUT` step; the adapter pulls the `Your assignment…`
body out as the card's description and the conversation's first task prompt,
so a subagent row starts with what it was asked to do.

Liveness is per install, not per conversation: the adapter scans `/proc` for
the `antigravity` Electron process. With the app alive `live` is left unknown
(null); with no app process every running/sleeping conversation reads
`exited`. There is no per-run stop surface (`hasStop: false`).

## Scope

Every harness keeps its own history; the `--window-hours` window (default 12h)
keeps the *board* focused on what happened recently.

History longer than that is the **stats dashboard** (`/stats.html`, GET
`/api/stats`), which ignores the window and aggregates everything each
harness's telemetry still holds. A range is picked in the page — last 24
hours, last 7 days, last 30 days, a calendar month, all history, or a
hand-set from/to pair — and every range is charted at one grain (hourly for
spans up to 48h, daily beyond) with grouped tables by project, harness,
provider and model.

How far back that reaches — and how finely it can be attributed — is a
property of each harness, not of AgenQ:

| Harness | How long the data lives | Usage resolution (and what limits it) |
|---|---|---|
| ZCode | Until ZCode's own retention prunes it — AgenQ reads the SQLite DB as-is (on the reference machine: back to late August, ~62k request rows). | **hour** — every `model_usage` row carries `started_at`, `provider_id`, `model_id` and the session's directory, so any range down to a single hour is exact. |
| Hermes | Until sessions are deleted; archived and hidden sessions are excluded (the board's rule). | **day** — `session_model_usage` keeps per-(session, model, provider) cumulative counts with a first/last-seen pair and no per-request timestamps, so usage is attributed to the day that pair first called the API. A session spanning a month boundary does not split. Its `messages` table carries per-message timestamps but no per-request token split, so it cannot recover a finer grain today. Counted at the main task (`task = ''`) — the same rows the board's `sessions.*_tokens` totals hold — so the dashboard's BY HARNESS row matches the board; hermes also records housekeeping work (`title_generation`, `approval`, `background_review`, `vision`) in that table, and summing it in would inflate the totals by roughly a quarter. |
| DeepSeek Harness | Until a session is deleted or archived — the logs are append-only and DSH keeps immutable generations; on the reference machine ~1.3k logs / 822 MB back to late August. A cold stats walk decodes that history (roughly two minutes here); the adapter keeps the folded aggregates in memory so later visits and the board's polls do not re-read it. | **hour** — every model call persists a timestamped usage event with provider and model, so the fold's stats accumulator keeps hour × provider × model buckets. |
| Antigravity | Until the conversation is deleted; the summary index and transcript for each conversation are read directly, so a deleted conversation disappears from both surfaces. | **hour** — every `PLANNER_RESPONSE` step in the transcript carries its own model id, input/cache-read/output token counts and timestamp, so usage is exact at the hour. |

Whatever a harness has already pruned is gone for every reader, including
AgenQ. The stats page renders each harness's observed coverage interval and
its grain in the banner, marks a range "partial" for a harness whose
telemetry starts after that range's first whole bucket (numbers there
undercount; they are never silently padded), and leaves a day-grain harness's
usage out of an hour-grain range entirely rather than spreading a day across
24 bars — its agents/duration still count, and the page says which harness
was left out and why. A session log written in a generation the adapter's fold
cannot interpret is left out too, and named in that harness's notes: the board
only ever reads in-window sessions, so an old unsupported log would otherwise
vanish from the stats total with nothing said.
