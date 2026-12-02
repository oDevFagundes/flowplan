// Retention of agent runs (openspec add-agents task 7.3): finished runs
// with their steps, suggestions and run tokens are deleted after
// FLOWPLAN_AGENT_RUN_DAYS (default 90, 1–3650), in batches, by the daily
// retention of lib/workflows/retention.ts. Conversations and their messages
// stay (they belong to the person; a message's run reference becomes empty).
// Running runs are never deleted.
import { all, run, sql } from "../db";

const BATCH = 500;
export function agentRunDays() {
  const n = Number.parseInt(process.env.FLOWPLAN_AGENT_RUN_DAYS || "", 10);
  return Number.isFinite(n) ? Math.min(3650, Math.max(1, n)) : 90;
}

export async function agentRunRetention(now = Date.now()) {
  let runs = 0;
  for (;;) {
    const old = await all<{ id: string }>(`SELECT id FROM agent_runs WHERE status<>'running' AND COALESCE(finished_at,started_at)<? LIMIT ${BATCH}`, now - agentRunDays() * 86_400_000);
    if (!old.length) break;
    runs += (await run(`DELETE FROM agent_runs WHERE id IN ${sql.jsonValues()}`, JSON.stringify(old.map((r) => r.id)))).changes;
    if (old.length < BATCH) break;
  }
  // Finished background jobs (lib/agents/jobs.ts) after the same time; a
  // slot's dedupe stays in automation_runs.
  await run("DELETE FROM agent_jobs WHERE status IN ('done','failed','cancelled') AND COALESCE(finished_at,created_at)<?", now - agentRunDays() * 86_400_000);
  return runs;
}

// The Activity tab's totals of the last 30 days (agent-conversations "Activity and audit").
export async function agentTotals(pageId: string, now = Date.now()) {
  const since = now - 30 * 86_400_000;
  const [r] = await all<{ conversations: number; runs: number; tokens: number }>(
    "SELECT COUNT(DISTINCT conversation_id) conversations,COUNT(*) runs,COALESCE(SUM(tokens_in+tokens_out),0) tokens FROM agent_runs WHERE page_id=? AND started_at>=?",
    pageId,
    since,
  );
  const [s] = await all<{ applied: number; waiting: number }>(
    "SELECT COALESCE(SUM(CASE WHEN s.state='applied' THEN 1 ELSE 0 END),0) applied,COALESCE(SUM(CASE WHEN s.state='open' THEN 1 ELSE 0 END),0) waiting FROM agent_suggestions s JOIN agent_runs r ON r.id=s.run_id WHERE r.page_id=? AND r.started_at>=?",
    pageId,
    since,
  );
  return { conversations: Number(r.conversations), runs: Number(r.runs), tokens: Number(r.tokens), changesApplied: Number(s.applied), suggestionsWaiting: Number(s.waiting) };
}
