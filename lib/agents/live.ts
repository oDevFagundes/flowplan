// Live agent turns for the browser (openspec add-agents design §7): a turn
// starts a run and its follower on this instance; the follower's events are
// kept per run and passed to every open stream, so a browser that
// disconnects can reattach and get the rest (GET …/runs/{id}/events with
// Last-Event-ID). The run continues without a listener. Other instances,
// and this one after the buffer is gone, answer from the stored run.
import { one } from "../db";
import type { Identity } from "../types";
import { followRun } from "./follower";
import { startAgentRun, type StartedRun } from "./runs";
import type { RuntimeEvent } from "./runtime";

// What the browser gets: step, text, suggestion, done, error.
export type ChatEvent =
  | { type: "step"; callId: string; tool: string; input?: unknown; status: "running" | "ok" | "error"; preview?: string }
  // `full`: the whole stored answer (a reattach after the live buffer is
  // gone): it replaces what the browser has instead of adding to it.
  | { type: "text"; text: string; full?: boolean }
  | { type: "suggestion"; suggestionId: string; tool: string; summary: string }
  | { type: "done"; status: string; usage?: { inputTokens: number; outputTokens: number } }
  | { type: "error"; message: string };
export type SequencedChatEvent = { seq: number; event: ChatEvent };

type LiveRun = { events: SequencedChatEvent[]; listeners: Set<(e: SequencedChatEvent) => void>; done: boolean };
const store = globalThis as unknown as { flowplanAgentLive?: Map<string, LiveRun> };
const live = (store.flowplanAgentLive ??= new Map());
// Kept this long after done for late reattaches.
const KEEP_MS = 5 * 60_000;

function chatEvent(e: RuntimeEvent): ChatEvent | null {
  switch (e.type) {
    case "tool-call":
      return { type: "step", callId: e.callId, tool: e.tool, input: e.input, status: "running" };
    case "tool-result":
      return { type: "step", callId: e.callId, tool: e.tool, status: "ok", preview: e.preview?.slice(0, 500) };
    case "tool-error":
      return { type: "step", callId: e.callId, tool: e.tool, status: "error", preview: e.error?.slice(0, 500) };
    case "text":
      return { type: "text", text: e.text };
    case "suggestion":
      return { type: "suggestion", suggestionId: e.suggestionId, tool: e.tool, summary: e.summary };
    case "done":
      return e.status === "error" ? null : { type: "done", status: e.status, usage: e.usage };
    default:
      return null;
  }
}

function push(runId: string, event: ChatEvent) {
  const entry = live.get(runId);
  if (!entry || entry.done) return;
  const sequenced = { seq: entry.events.length + 1, event };
  entry.events.push(sequenced);
  if (event.type === "done" || event.type === "error") entry.done = true;
  for (const l of entry.listeners) l(sequenced);
  if (entry.done) setTimeout(() => live.delete(runId), KEEP_MS).unref?.();
}

// Starts a turn: the run on personal-agents and its follower here. Errors
// before the run starts (access, quota, limits, unavailable) are thrown.
export async function startAgentTurn(user: Identity, raw: unknown, trigger: "chat" | "ask" | "mcp" = "chat"): Promise<StartedRun & { followed: Promise<void> }> {
  const started = await startAgentRun(user, raw, trigger);
  live.set(started.runId, { events: [], listeners: new Set(), done: false });
  const followed = followRun(started.runId, {
    onEvent: (e) => {
      const event = chatEvent(e.event);
      if (event) push(started.runId, event);
      if (e.event.type === "done" && e.event.status === "error") push(started.runId, { type: "error", message: e.event.error || "Der Agent konnte nicht antworten." });
    },
  })
    .then((result) => {
      // Ended without a done from the runtime (connection lost).
      if (!live.get(started.runId)?.done) push(started.runId, result.status === "error" ? { type: "error", message: "Die Verbindung zum Agenten ist abgebrochen." } : { type: "done", status: String(result.status) });
    })
    .catch((error) => {
      console.error("Agent run follower failed", error);
      push(started.runId, { type: "error", message: "Der Agent konnte nicht antworten." });
    });
  // Settles once the run's end is stored (ask_agent over MCP waits for it).
  return { ...started, followed };
}

// The events of a run after `after`, then every new one until done. Without
// a buffer here, the stored run answers: its answer and its end, once it
// has one (checked every second).
export function subscribeRun(runId: string, after: number, listener: (e: SequencedChatEvent) => void): () => void {
  const entry = live.get(runId);
  if (entry) {
    for (const e of entry.events) if (e.seq > after) listener(e);
    if (entry.done) return () => {};
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }
  let stopped = false;
  const poll = async () => {
    while (!stopped) {
      const row = await one<{ status: string; tokens_in: number; tokens_out: number; error: string | null }>("SELECT status,tokens_in,tokens_out,error FROM agent_runs WHERE id=?", runId);
      if (!row) return listener({ seq: after + 1, event: { type: "error", message: "Lauf nicht gefunden." } });
      if (row.status !== "running") {
        const answer = await one<{ content: string }>("SELECT content FROM agent_messages WHERE run_id=? AND role='assistant'", runId);
        // The stored answer as a whole, and the end.
        const base = after;
        if (answer) listener({ seq: base + 1, event: { type: "text", text: answer.content, full: true } });
        listener(
          row.status === "error"
            ? { seq: base + 2, event: { type: "error", message: row.error || "Der Agent konnte nicht antworten." } }
            : { seq: base + 2, event: { type: "done", status: row.status, usage: { inputTokens: Number(row.tokens_in), outputTokens: Number(row.tokens_out) } } },
        );
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  };
  void poll().catch(() => listener({ seq: after + 1, event: { type: "error", message: "Der Agent konnte nicht antworten." } }));
  return () => {
    stopped = true;
  };
}

// The SSE text of one event.
export const sseOf = (e: SequencedChatEvent) => `id: ${e.seq}\nevent: ${e.event.type}\ndata: ${JSON.stringify(e.event)}\n\n`;
