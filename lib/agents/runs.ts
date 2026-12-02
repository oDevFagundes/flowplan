// Starting an agent run (openspec add-agents design §7, §11, §13, §14;
// spec agent-runtime "Starting and following runs"): Flowplan checks access,
// the AI switches, the quotas and the limits before anything reaches
// personal-agents, records the message and the run, mints the run token and
// starts the run. When personal-agents cannot be reached, nothing is
// recorded as started.
import { z } from "zod";
import { all, id, one, run } from "../db";
import { HttpError } from "../auth";
import { requireModule } from "../instance-modules";
import { limitAgentMessages, LimitError } from "../action-limits";
import { aiGate } from "../ai/resolve";
import { AI_REASON_TEXT } from "../ai/features";
import { requireQuota } from "../ai/quota";
import type { Identity } from "../types";
import { mayUseAgent, requireAgent } from "./store";
import { mintRunToken, revokeRunTokens } from "./run-tokens";
import { runModel, startRun } from "./runtime";
import { contextChecker } from "./scope";
import { renderSkill, usableSkills } from "../skills";
import type { Agent, AgentTrigger } from "./types";

export const AGENT_MESSAGE_MAX = 20_000;
// The conversation sent with a run: the newest messages, oldest first.
const HISTORY_MESSAGES = 40;
const HISTORY_CHARS = 100_000;

export const chatInput = z.object({
  pageId: z.uuid(),
  conversationId: z.uuid().optional(),
  message: z.string().trim().min(1).max(AGENT_MESSAGE_MAX),
  // Ask AI (lib/agents/ask.ts): the page open beside the panel.
  openPageId: z.uuid().optional(),
});

// Quota reservations of running runs, released when the run ends.
const reservations = new Map<string, () => void>();
export function releaseQuota(runId: string) {
  reservations.get(runId)?.();
  reservations.delete(runId);
}

export function contextDescription(agent: Agent, trigger: AgentTrigger, extra = "") {
  return [`Agent "${agent.name}" (@${agent.handle}) in a Flowplan space.`, `Trigger: ${trigger}.`, `Context: ${contextChecker(agent).describe()}`, extra].filter(Boolean).join(" ");
}

export type StartedRun = { runId: string; conversationId: string; messageId: string };

export async function startAgentRun(user: Identity, raw: unknown, trigger: AgentTrigger = "chat"): Promise<StartedRun> {
  const input = chatInput.parse(raw);
  if (user.demo) throw new HttpError(403, "In der Demo nicht verfügbar. Registriere dich, um das zu nutzen.");
  await requireModule("agents");
  const { page, agent } = await requireAgent(user, input.pageId);
  const use = await mayUseAgent(user, page, agent);
  if (!use.ok) throw new HttpError(403, use.reason);
  if ((trigger === "chat" || trigger === "ask") && !agent.triggers.chat) throw new HttpError(403, "Dieser Agent antwortet nicht im Chat.");
  // Over MCP (ask_agent): only an active agent with the MCP trigger on.
  if (trigger === "mcp") {
    if (agent.status !== "active") throw new HttpError(403, "Dieser Agent ist nicht aktiv.");
    if (!agent.triggers.mcp) throw new HttpError(403, "Dieser Agent ist über MCP nicht erreichbar.");
  }
  // Ask AI: the open page must lie inside the agent's context and be open to the AI.
  let openPage: { id: string; title: string } | null = null;
  if (trigger === "ask") {
    if (!input.openPageId) throw new HttpError(400, "Keine Seite geöffnet.");
    const { askRefusal } = await import("./ask");
    const refusal = await askRefusal(user, page, agent, input.openPageId);
    if (refusal) throw new HttpError(403, refusal);
    openPage = (await one<{ id: string; title: string }>("SELECT id,title FROM pages WHERE id=?", input.openPageId)) ?? null;
  }
  // The AI switches of the instance and the person (lib/ai/resolve.ts),
  // without Flowplan's own provider: models run in personal-agents.
  const reason = await aiGate(user, "agents", { workspaceId: page.workspace_id });
  if (reason) throw new HttpError(reason === "no-provider" ? 409 : 403, AI_REASON_TEXT[reason][0]);
  // A conversation belongs to the person who started it.
  let conversationId = input.conversationId;
  if (conversationId) {
    const conv = await one<{ page_id: string; user_id: string }>("SELECT page_id,user_id FROM agent_conversations WHERE id=?", conversationId);
    if (!conv || conv.page_id !== page.id || conv.user_id !== user.id) throw new HttpError(404, "Unterhaltung nicht gefunden.");
    // One running turn per conversation (task 4.5).
    if (await one("SELECT 1 FROM agent_runs WHERE conversation_id=? AND status='running'", conversationId))
      throw new LimitError("Der Agent antwortet in dieser Unterhaltung noch. Warte, bis die Antwort fertig ist.", 5);
  }
  // The quota before anything is started (task 3.3): an estimate, settled
  // with the tokens the runtime reports at done.
  // Resolved first, so the quota, the stored run and the request use the same model.
  const model = await runModel(agent.model);
  const history = conversationId ? await conversationHistory(conversationId) : [];
  const size = history.reduce((n, m) => n + m.content.length, 0) + input.message.length + agent.instructions.length;
  const grant = await requireQuota(user, { feature: "agents", model, tokensIn: Math.ceil(size / 4) + 2000, tokensOut: 2048 });
  if (grant.model) {
    // A continuation on another of Flowplan's models does not apply to agents.
    grant.release();
    throw new HttpError(429, "Dein KI-Kontingent ist aufgebraucht.");
  }
  try {
    limitAgentMessages(user.id, page.id);
  } catch (e) {
    grant.release();
    throw e;
  }
  const now = Date.now();
  const runId = id();
  const messageId = id();
  const isNew = !conversationId;
  conversationId ??= id();
  if (isNew)
    await run(
      "INSERT INTO agent_conversations(id,page_id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?)",
      conversationId,
      page.id,
      user.id,
      input.message.replace(/\s+/g, " ").slice(0, 120),
      now,
      now,
    );
  await run(
    "INSERT INTO agent_runs(id,page_id,conversation_id,trigger,acting_user_id,agent_version,model,status,started_at) VALUES(?,?,?,?,?,?,?,'running',?)",
    runId,
    page.id,
    conversationId,
    trigger,
    user.id,
    agent.version,
    model,
    now,
  );
  await run("INSERT INTO agent_messages(id,conversation_id,role,content,run_id,created_at) VALUES(?,?,'user',?,?,?)", messageId, conversationId, input.message, runId, now);
  // Skills named in the instructions, for the acting person only (task 4.4).
  const instructions = await withSkills(user, runId, agent.instructions);
  const token = await mintRunToken({ runId, pageId: page.id, agentVersion: agent.version, actingUserId: user.id, scope: user.apiScope && user.apiScope !== "write" ? "read" : "write", trigger });
  try {
    await startRun({
      runId,
      agent: { id: page.id, version: agent.version, name: agent.name, instructions, model, maxSteps: agent.stepLimit },
      messages: [...history, { role: "user", content: input.message }],
      context: {
        trigger,
        description: contextDescription(agent, trigger, trigger === "mcp" ? `Asked by an outside AI client over MCP for ${user.name.replace(/"/g, "'").slice(0, 120)}${user.apiScope === "write" ? "" : " with a read-only token: change tools are off"}.` : openPage ? `Asked from the Ask AI panel while the person has the page "${openPage.title.replace(/"/g, "'").slice(0, 200)}" (id ${openPage.id}) open; "this page" means that page.` : ""),
      },
      runToken: token,
    });
  } catch (e) {
    // Not started: nothing is recorded as started (agent-runtime spec).
    grant.release();
    await revokeRunTokens(runId);
    await run("DELETE FROM agent_runs WHERE id=?", runId);
    await run("DELETE FROM agent_messages WHERE id=?", messageId);
    if (isNew) await run("DELETE FROM agent_conversations WHERE id=?", conversationId);
    throw e;
  }
  reservations.set(runId, grant.release);
  await run("UPDATE agent_conversations SET updated_at=? WHERE id=?", now, conversationId);
  return { runId, conversationId, messageId };
}

// Instructions name skills by their slash name (agent-pages "Skills in
// instructions"). A skill the acting person may use is added to the
// instructions; one they may not use, or that is off, is left out, and a
// step says so (Flowplan's record of the run).
const SKILL_REF = /(?:^|[\s(])\/([a-z0-9][a-z0-9-]{0,63})(?![\w/-])/g;
export async function withSkills(user: Identity, runId: string, instructions: string) {
  const named = [...new Set([...instructions.matchAll(SKILL_REF)].map((m) => m[1]))].slice(0, 10);
  if (!named.length) return instructions;
  const usable = new Map((await usableSkills(user)).map((s) => [s.name, s]));
  const parts = [instructions];
  let n = 0;
  for (const name of named) {
    const skill = usable.get(name);
    let text: string | null = null;
    if (skill)
      try {
        text = renderSkill(skill, {});
      } catch {
        text = skill.body;
      }
    if (text) parts.push(`\n\n## Skill /${name}\n\n${text}`);
    await run(
      "INSERT INTO agent_steps(run_id,n,tool,input,result,mode,outcome,returned,ms,created_at) VALUES(?,?,?,?,?,'read',?,'{}',0,?)",
      runId,
      ++n,
      "load_skill",
      JSON.stringify({ name }),
      text ? `Skill /${name} loaded.` : `Skill /${name} is not available to this person; the agent answers without it.`,
      text ? "ok" : "refused",
      Date.now(),
    );
  }
  return parts.join("");
}

async function conversationHistory(conversationId: string) {
  const rows = await all<{ role: "user" | "assistant"; content: string }>(
    "SELECT role,content FROM agent_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT ?",
    conversationId,
    HISTORY_MESSAGES,
  );
  const out: { role: "user" | "assistant"; content: string }[] = [];
  let chars = 0;
  for (const r of rows) {
    if (chars + r.content.length > HISTORY_CHARS) break;
    chars += r.content.length;
    out.unshift({ role: r.role, content: r.content });
  }
  return out;
}
