# AgenQ

Live mission-control monitor for AI coding-agent harnesses — ZCode, [Hermes](https://github.com/NousResearch/hermes-agent), [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), MiMo Desktop (MiMoCode), [OpenCode](https://opencode.ai) and Antigravity today, any telemetry-leaving tool next — so every subagent a run dispatches is easy to monitor at a glance. 🚀

AgenQ reads (read-only) the telemetry harnesses already write on disk and turns it into a live board:

![AgenQ mission control — six runs merged onto one board ordered by project and then recency (a 12h window; Σ in 474.09M, out 2.12M, 2.7k requests across 14 agents), every row carrying its color-coded harness letter mark (blue Z for zcode, violet D for DeepSeek Harness, green A for Antigravity) and every card a role badge derived from the role's own name (main cards use the board's pilot icon); the header carries the totals, the ? legend button, the 📊 stats link, the project filter and the live/frozen pill (amber here — the board is frozen for the capture), with the ACTIVE NOW strip holding four sessions and the recent-activity feed beside it in full width; every card draws its token-burn sparkline against the same 200k context cliff, with its ⏱ live duration, stats line and todo list — the Antigravity run's main card reads ctx 512.2k in red, its subagents 508.5k, 498.5k, 351.8k and lower, and the zcode run 177.3k; the RumaQ V2 run header reports 8 spawned and 2 running, hangs its main card on the left, and shows six subagent cards (each carrying the manager's assignment as its description) plus a "show all 8 subagents — 2 more" toggle; every card carries a 💬 button into the live conversation](docs/screenshot.png)

- **One merged board** — sessions from every mounted harness mix in the same tree, ticker, Active Now strip and failure panel, ordered by project and then recency; only the small boxed-letter mark (a blue Z for zcode, an orange H for hermes, a violet D for deepseek, a magenta O for opencode, a green A for Antigravity — each harness has its own accent color, hover for the name) says which harness runs an agent — nothing else is separated
- **Agent tree** — the main session with every dispatched subagent under it (role, model, live status). A role is whatever the harness reports, so the board never carries its own role list: each card's badge is the role's initials in a hue derived from its name (S, GP, TNC …), which means a profile a project renames, adds or retires renders correctly with no change here — and the ? legend lists the roles actually on the board, with their badges, as the decoder
- **Collapsed subagent lists** — a run that dispatched more than 6 subagents shows its 6 most recent and ends in a toggle for the rest, naming how many cards are hidden and how many of those are running (a 146-subagent run reads "show all 146 subagents — 140 more, 2 running"); the toggle folds back and survives every re-render, and a failure or ticker jump into a card the tree is not showing — a capped-away subagent, or a session the project filter excludes — opens the run and lifts the filter first instead of landing on nothing
- **Token-burn sparklines** — input tokens per request per agent — main sessions and subagents alike — with a dashed marker at the context cliff, a 200K line every card shares (the fill gauge and the detail panel measure against it too, so the same number means the same thing on every row)
- **Live todos** — each agent's todo list, animated as it progresses; every card shares the same anatomy (live duration, stats, sparkline, todos) — the ⏱ duration is the session's live time, from its start to its last activity (a still-running card shows the span it has been alive so far) — and the main session card ("main", like a role) sits leftmost in the row, hung off a header that carries the session title plus run totals (sum of in/out/reqs, cache hit, spawned subagent count, how many are running, live time across the whole run, last activity across the whole tree)
- **Active Now strip** — every session with a heartbeat in the last 5m; click a row to expand it into a live detail panel: the current tool call with its actual arguments, the latest thinking excerpt, todo progress, diff summary, context-window fill, turn timings (duration, time-to-first-token, retries), a full token breakdown (cache read/write, reasoning) and recent errors
- **Live conversation** — the 💬 button opens the session's full conversation in a new tab (user prompts, assistant replies, collapsed thinking, tool calls with status), streaming new messages as they happen; the header carries the harness mark too. The button lives on Active Now rows, main-session cards and every subagent card

![AgenQ live conversation — a DeepSeek Harness session, opened from its Active Now chip's 💬 button and streaming: the header carries the harness mark and the session title, then an assistant reply mid-turn, collapsed thinking rows and tool chips with their final status (the last one still running)](docs/screenshot-conversation.png)
- **Recent activity** — tool calls, session errors and session starts in one feed (capped at 20 rows), filterable by category; when the failure panel is empty the feed takes the full row width and each row shows more: project, status word, output size and exact timestamps (the failed panel side stays empty in that mode)
- **Stats dashboard** — a separate page (📊 stats in the board header) for the history the live window cannot show. Pick any range: last 24 hours, last 7 days, last 30 days, a single calendar month, all history, or your own from/to pair. Each range renders a bucket diagram (hourly for spans up to 48h, daily beyond) plus tables grouped by total, harness, project, provider and model — token sums, requests, agents/subagents and session duration. The coverage banner says how far back each harness's data reaches *and how finely it can be attributed*: a harness that only records daily totals is left out of an hourly range rather than having one day's tokens spread across 24 bars — undercounting is reported, never silently invented. Relative ranges track the clock (a refresh recomputes them), and a hand-typed span too wide to chart is declined with a message rather than rendered as millions of bars
- **Freeze** — the live pill (top right) is a button: click it to pause all board updates (board, detail panel, recent-activity feed) at the current moment — for reading long todos, comparing numbers between runs or taking screenshots; the pill turns amber and shows when it froze, click again to resume, refreshing at once
- **Failure alerts** — rate limits and crashed agents turn red the moment they happen; a hollow dot means the process already exited
- **Harness warnings** — when an adapter has to degrade its data (a log generation it can't fold, a damaged frame, an unreadable log), an amber strip at the top of the board lists the notices, so a harness whose data is partially missing says so instead of quietly showing nothing

![AgenQ board with the amber harness-warnings strip under the header, listing a DeepSeek Harness session skipped for a log format the adapter doesn't fold — the rest of the board renders normally around it, the ACTIVE NOW strip carrying a running DeepSeek Harness chip beside a running zcode chip, both marked with their harness letter](docs/screenshot-warnings.png)

The stats dashboard is the same data over a longer horizon, with the range under your control:

![AgenQ stats dashboard — the RANGE bar up top offers last 24 hours / last 7 days / last 30 days / a calendar month / all history plus a from–to pair with an apply button; the selected Last 30 days range renders a stacked in/out bucket diagram with a partial-range note for Antigravity (its telemetry starts Nov 27, so earlier days are missing) and five tables (TOTAL, BY HARNESS, BY PROJECT, BY PROVIDER, BY MODEL) each showing Σ in, Σ out, requests, agents, subagents, summed duration and a share bar — Antigravity contributes 422.89M in / 2.63M out / 2.1k requests under Google's gemini-4-hydrogen and gemini-4-neon rows; below them the DATA COVERAGE banner gives each harness's telemetry span and its usage resolution as a grain tag (ZCode hour, Hermes day, DeepSeek Harness hour, Antigravity hour) with each harness's own caveats](docs/screenshot-stats.png)

## Quick start

Linux, with at least one supported harness already used on the machine — AgenQ reads the telemetry it leaves on disk (no dependencies, no build step, no writes):

```bash
curl -fsSL https://raw.githubusercontent.com/ahaqqu/AgenQ/main/install.sh | bash
```

The installer installs [Bun](https://bun.sh) if it's missing, clones AgenQ to `~/.local/share/agenq`, and starts the board at http://localhost:8765. From then on, `agenq` starts it again (`agenq --port 8791` for a different port).

To install from a checkout instead: `git clone https://github.com/ahaqqu/AgenQ && cd AgenQ && ./install.sh`.

Everything else — server flags, manual setups, and the one write AgenQ can perform — is in [docs/running.md](docs/running.md). The API the board polls (`/api/state`, the lazy detail and conversation feeds, the stop action) is documented in [docs/api.md](docs/api.md).

## Where the data comes from

AgenQ is harness-agnostic: a per-harness adapter reads the telemetry a harness already writes on disk, and every harness merges into one board (see the [adapter contract](harness/README.md)).

- **MiMo Desktop** — the trajectory SQLite DB at `~/.local/share/mimocode/mimocode.db` (Windows installs via `/mnt/c/Users/<user>/.local/share/mimocode/mimocode.db` when AgenQ runs in WSL).
- **ZCode** — the SQLite DB at `~/.zcode/cli/db/db.sqlite` plus its per-session agents directory.
- **Hermes** — the SQLite DB at `~/.hermes/state.db`.
- **DeepSeek Harness** — the session event logs under `~/.dsh/sessions/`, plus `~/.dsh/storages/workspace.json` and each session's kernel lock.
- **OpenCode** — the SQLite DB at `~/.local/share/opencode/opencode.db` (a Windows install is read through `/mnt/c/Users/<user>/…` when AgenQ runs in WSL, staged into a local cache because SQLite WAL will not read over a `/mnt` mount).
- **Antigravity** — the conversation summary index at `~/.gemini/antigravity/conversation_summaries.db` for the session tree, titles and status, plus each conversation's own `brain/<id>/.system_generated/logs/transcript.jsonl` for steps, tokens and chat; the protobuf trajectory DBs are deliberately not read.

Adapters can surface only what a harness records, so [docs/harness-data-parity.md](docs/harness-data-parity.md) tracks every board slot per harness, and [docs/data-sources.md](docs/data-sources.md) lists every file, table and column AgenQ reads — including how long each harness keeps its history, which is what the stats dashboard's coverage banner reports at runtime.

## Status

v0.1.0 — end-to-end working monitor (server + UI). Roadmap and design notes live in the [issues](https://github.com/ahaqqu/AgenQ/issues).
