// The chat routes of agent pages (openspec add-agents design §7), used by
// app/api/[...path]/handler.ts:
//   GET  /api/agents?page={openPageId}              the agents Ask AI offers there
//   POST /api/agents/{pageId}/chat                {message, conversationId?, via?: "ask", openPageId?}
//   GET  /api/agents/{pageId}/runs/{runId}/events  (Last-Event-ID to reattach)
//   POST /api/agents/{pageId}/runs/{runId}/stop
// The chat answers with Server-Sent Events: step, text, suggestion, done,
// error. Refusals (access, AI switches, quota, limits, "agents are
// unavailable") come before the stream, as JSON with their status. The run
// goes on when the browser disconnects.
import { z } from "zod";
import { one } from "../db";
import { HttpError } from "../auth";
import { pagesChanged } from "../workspace-live";
import type { Identity } from "../types";
import { stopAgentRun } from "./follower";
import { sseOf, startAgentTurn, subscribeRun, type SequencedChatEvent } from "./live";
import { requireAgent } from "./store";

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};

function stream(runId: string, after: number, signal: AbortSignal, first?: string) {
  const encoder = new TextEncoder();
  let stop = () => {};
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {}
      };
      if (first) send(first);
      const ping = setInterval(() => send(": ping\n\n"), 15_000);
      let unsubscribe = () => {};
      stop = () => {
        clearInterval(ping);
        unsubscribe();
        try {
          controller.close();
        } catch {}
      };
      unsubscribe = subscribeRun(runId, after, (e: SequencedChatEvent) => {
        send(sseOf(e));
        if (e.event.type === "done" || e.event.type === "error") queueMicrotask(stop);
      });
      signal.addEventListener("abort", () => stop());
    },
    cancel() {
      stop();
    },
  });
}

export async function agentChatResponse(user: Identity, pageId: string, body: unknown, signal: AbortSignal) {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  // From the Ask AI panel ({via: "ask", openPageId}): recorded with the
  // trigger "ask", the open page checked against the context.
  const trigger = input.via === "ask" ? "ask" : "chat";
  const { via: _via, ...rest } = input;
  void _via;
  const started = await startAgentTurn(user, { ...rest, pageId: z.uuid().parse(pageId) }, trigger);
  // Other tabs refresh the conversation list (the workspace live signal).
  pagesChanged([pageId]);
  // The first event names the run and the conversation, for a reattach.
  const hello = `event: run\ndata: ${JSON.stringify({ type: "run", runId: started.runId, conversationId: started.conversationId })}\n\n`;
  return new Response(stream(started.runId, 0, signal, hello), { headers: { ...SSE_HEADERS, "X-Agent-Run": started.runId } });
}

// Who may follow or stop a run: the person it ran for, or an editor of the agent.
async function requireRunAccess(user: Identity, pageId: string, runId: string) {
  const runRow = await one<{ page_id: string; acting_user_id: string | null }>("SELECT page_id,acting_user_id FROM agent_runs WHERE id=?", z.uuid().parse(runId));
  if (!runRow || runRow.page_id !== pageId) throw new HttpError(404, "Lauf nicht gefunden.");
  if (runRow.acting_user_id === user.id) await requireAgent(user, pageId);
  else await requireAgent(user, pageId, true);
}

export async function agentEventsResponse(user: Identity, pageId: string, runId: string, lastEventId: string | null, signal: AbortSignal) {
  await requireRunAccess(user, pageId, runId);
  const after = Math.max(0, Number.parseInt(lastEventId || "0", 10) || 0);
  return new Response(stream(runId, after, signal), { headers: SSE_HEADERS });
}

export async function agentStopResponse(user: Identity, pageId: string, runId: string) {
  await requireRunAccess(user, pageId, runId);
  return Response.json(await stopAgentRun(user, runId), { headers: { "Cache-Control": "no-store" } });
}

// GET /api/agents/{pageId}/… for the agent page's tabs (lib/agents/views.ts).
export async function agentGet(user: Identity, pageId: string, rest: string[]): Promise<unknown> {
  const views = await import("./views");
  if (rest.length === 1 && rest[0] === "conversations") return await views.agentConversations(user, pageId);
  if (rest.length === 2 && rest[0] === "conversations") return await views.agentConversation(user, pageId, rest[1]);
  if (rest.length === 1 && rest[0] === "models") return await views.agentModels(user, pageId);
  if (rest.length === 1 && rest[0] === "choices") return await views.agentChoices(user, pageId);
  if (rest.length === 1 && rest[0] === "versions") return await views.agentVersionList(user, pageId);
  if (rest.length === 1 && rest[0] === "activity") return await views.agentActivity(user, pageId);
  if (rest.length === 2 && rest[0] === "runs") return await views.agentRunDetail(user, pageId, rest[1]);
  return undefined;
}
