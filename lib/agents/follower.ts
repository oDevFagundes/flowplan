// The run follower (openspec add-agents design §14): consumes a run's
// events from personal-agents, passes them to open browser streams,
// resumes with Last-Event-ID after a dropped connection, and at `done`
// stores the answer once, updates the run (status, tokens), revokes the run
// token, counts the tokens against the AI quota and adds the audit entry.
// Links in the answer to pages or records the run did not get from a tool
// (Flowplan's own record, agent_steps) are removed.
import { all, id, one, run } from "../db";
import { auditAsync } from "../audit";
import { HttpError } from "../auth";
import { recordQuotaUsage } from "../ai/quota";
import { pagesChanged } from "../workspace-live";
import type { Identity } from "../types";
import { revokeRunTokens } from "./run-tokens";
import { runEvents, stopRun, type RuntimeEvent, type SequencedEvent } from "./runtime";
import { releaseQuota } from "./runs";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const LINK = /\[([^\]\n]*)\]\(([^)\s]+)\)/g;

// The pages and records the tools of a run returned (agent_steps.returned).
export async function returnedItems(runId: string) {
  const pages = new Set<string>(),
    rows = new Set<string>();
  for (const s of await all<{ returned: string }>("SELECT returned FROM agent_steps WHERE run_id=? AND outcome IN ('ok','applied')", runId)) {
    try {
      const r = JSON.parse(s.returned) as { pages?: string[]; rows?: string[] };
      for (const p of r.pages ?? []) pages.add(p.toLowerCase());
      for (const w of r.rows ?? []) rows.add(w.toLowerCase());
    } catch {}
  }
  return { pages, rows };
}

// A citation keeps its link only when it points to a page (and record) a
// tool returned in this run; otherwise it stays as plain text.
export function cleanCitations(markdown: string, returned: { pages: Set<string>; rows: Set<string> }) {
  return markdown.replace(LINK, (whole, text: string, url: string) => {
    const page = new RegExp(`(?:[#&?]page=|flowplan://page/)(${UUID})`, "i").exec(url)?.[1];
    if (!page) return whole;
    const row = new RegExp(`[#&?]row=(${UUID})`, "i").exec(url)?.[1];
    const ok = returned.pages.has(page.toLowerCase()) && (!row || returned.rows.has(row.toLowerCase()));
    return ok ? whole : text;
  });
}

type DoneEvent = Extract<RuntimeEvent, { type: "done" }>;

// Stores the end of a run once (a second call changes nothing).
export async function finishRun(runId: string, done: DoneEvent, text: string, lastEvent = 0) {
  const runRow = await one<{ page_id: string; conversation_id: string | null; acting_user_id: string | null; model: string; trigger: string }>(
    "SELECT page_id,conversation_id,acting_user_id,model,trigger FROM agent_runs WHERE id=?",
    runId,
  );
  if (!runRow) return false;
  const tokensIn = Math.max(0, Math.round(Number(done.usage?.inputTokens) || 0));
  const tokensOut = Math.max(0, Math.round(Number(done.usage?.outputTokens) || 0));
  const status = (["done", "stopped", "limit", "error"] as const).includes(done.status) ? done.status : "error";
  const changed = await run(
    "UPDATE agent_runs SET status=?,tokens_in=?,tokens_out=?,last_event=?,finished_at=?,error=? WHERE id=? AND status='running'",
    status,
    tokensIn,
    tokensOut,
    lastEvent,
    Date.now(),
    done.error ? String(done.error).slice(0, 500) : null,
    runId,
  );
  await revokeRunTokens(runId);
  releaseQuota(runId);
  if (!changed.changes) return false;
  const answer = cleanCitations(text, await returnedItems(runId)).trim();
  if (runRow.conversation_id && answer) {
    await run("INSERT INTO agent_messages(id,conversation_id,role,content,run_id,created_at) VALUES(?,?,'assistant',?,?,?)", id(), runRow.conversation_id, answer, runId, Date.now());
    await run("UPDATE agent_conversations SET updated_at=? WHERE id=?", Date.now(), runRow.conversation_id);
  }
  // Agents share the AI quota with the other features (design §11).
  if (tokensIn || tokensOut) await recordQuotaUsage({ userId: runRow.acting_user_id, kind: "person", model: runRow.model || "agents", tokensIn, tokensOut });
  const steps = await one<{ n: number }>("SELECT COUNT(*) n FROM agent_steps WHERE run_id=?", runId);
  if (runRow.acting_user_id) await auditAsync(runRow.acting_user_id, "agent.run", runRow.page_id, `${runRow.trigger} ${status}, ${Number(steps?.n ?? 0)} tool calls, ${tokensIn}+${tokensOut} tokens (run ${runId})`);
  pagesChanged([runRow.page_id]);
  return true;
}

export type FollowOptions = {
  // Awaited before the next event (a background run stores its progress).
  onEvent?: (event: SequencedEvent) => void | Promise<void>;
  // Resume after this event with the answer so far (a background run taken
  // up by another worker after a lost lease, design §8).
  after?: number;
  text?: string;
  signal?: AbortSignal;
  // Reconnects after a dropped connection before giving up.
  maxReconnects?: number;
  retryMs?: number;
};

// Follows a run to its end. Starts at the first event (the answer is built
// from all of them), or after `options.after` with the answer so far, and
// resumes after the last one it saw when the connection drops; events are
// passed on once each. `finished`: this call stored the end of the run.
export async function followRun(runId: string, options: FollowOptions = {}) {
  let last = options.after ?? 0;
  let text = options.text ?? "";
  let done: DoneEvent | null = null;
  let failures = 0;
  const maxReconnects = options.maxReconnects ?? 20;
  while (!done && !options.signal?.aborted) {
    let progressed = false;
    try {
      for await (const e of runEvents(runId, last, options.signal)) {
        if (e.seq <= last) continue;
        last = e.seq;
        progressed = true;
        if (e.event.type === "text") text += e.event.text;
        if (e.event.type === "done") done = e.event;
        await options.onEvent?.(e);
        // Detached meanwhile (a background worker that lost its lease):
        // not one event more, and the end stays for whoever follows now.
        if (options.signal?.aborted) break;
      }
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) break;
    }
    if (done || options.signal?.aborted) break;
    failures = progressed ? 0 : failures + 1;
    if (failures > maxReconnects) break;
    await new Promise((r) => setTimeout(r, Math.min(5000, (options.retryMs ?? 250) * 2 ** Math.min(failures, 5))));
  }
  if (options.signal?.aborted) return { status: "detached" as const, text, last, finished: false };
  // The runtime is gone or forgot the run: the run failed, its token ends.
  done ??= { type: "done", status: "error", steps: 0, usage: { inputTokens: 0, outputTokens: 0 }, error: "The connection to personal-agents was lost." };
  const finished = await finishRun(runId, done, text, last);
  return { status: done.status, text, last, finished };
}

// Stop (agent-conversations "Stop an answer"): the run token ends at once,
// so no further tool call is served; the runtime ends the run with done
// "stopped", which the follower stores.
export async function stopAgentRun(user: Identity, runId: string) {
  const runRow = await one<{ page_id: string; acting_user_id: string | null; status: string }>("SELECT page_id,acting_user_id,status FROM agent_runs WHERE id=?", runId);
  if (!runRow) throw new HttpError(404, "Lauf nicht gefunden.");
  if (runRow.acting_user_id !== user.id) {
    const { requireAgent } = await import("./store");
    await requireAgent(user, runRow.page_id, true);
  }
  await revokeRunTokens(runId);
  if (runRow.status !== "running") return { status: runRow.status };
  const status = await stopRun(runId).catch(() => null);
  return { status: status?.status ?? "stopped" };
}
