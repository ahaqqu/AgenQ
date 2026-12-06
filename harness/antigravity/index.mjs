// AgenQ Antigravity harness adapter (see ../README.md for the contract).
// Reads Google DeepMind's Antigravity IDE telemetry: the conversation summary
// index for the session list/tree, and the IDE's own JSONL transcript per
// conversation for steps, tokens, tools and chat.
import { cfg } from "./config.mjs";
import { snapshot } from "./snapshot.mjs";
import { sessionDetail, messages } from "./detail.mjs";
import { stats } from "./stats.mjs";

export default {
  id: "antigravity",
  label: "Antigravity",
  emoji: "🪐",
  // Conversations live inside the Electron app; there is no per-run process
  // AgenQ could safely terminate on its own.
  hasStop: false,
  cfg,
  stats,

  async snapshot(now) {
    return snapshot(now);
  },

  async detail(id) {
    return sessionDetail(id);
  },

  async messages(id, after) {
    return messages(id, after);
  },
};
