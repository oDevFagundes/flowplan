// Agents in the Ask AI panel (openspec add-agents design §9, spec
// agent-triggers "Agents in the Ask AI panel"): the panel offers the active
// agents a person may use whose context includes the open page. A picked
// agent talks through its own chat route (lib/agents/http.ts) with the
// trigger "ask" and the open page named; the conversation is an ordinary
// conversation of the person, so it shows on the agent's Chat tab.
import { all, one } from "../db";
import { HttpError } from "../auth";
import { aiMayRead } from "../ai/access";
import { aiGate } from "../ai/resolve";
import { moduleOff } from "../instance-modules";
import type { Identity, Page } from "../types";
import { loadAgent, mayUseAgent } from "./store";
import { contextChecker } from "./scope";
import type { Agent } from "./types";

export type AskAgent = { id: string; name: string; handle: string; description: string; icon: string | null };

// Why this agent may not answer about this page in Ask AI (null: it may).
export async function askRefusal(user: Identity, agentPage: Page, agent: Agent, openPageId: string): Promise<string | null> {
  if (agentPage.deleted_at || agent.status !== "active") return "Dieser Agent ist nicht aktiv.";
  // Ask AI behaves as the chat on the agent's page: its switch counts.
  if (!agent.triggers.chat) return "Dieser Agent antwortet nicht im Chat.";
  const use = await mayUseAgent(user, agentPage, agent);
  if (!use.ok) return use.reason;
  const open = await one<{ workspace_id: string; deleted_at: string | null }>("SELECT workspace_id,deleted_at FROM pages WHERE id=?", openPageId);
  if (!open || open.deleted_at || open.workspace_id !== agentPage.workspace_id || !(await contextChecker(agent).page(openPageId)))
    return "This page or record is outside this agent's context.";
  if (!(await aiMayRead(user, openPageId, null))) return "Diese Seite ist für die KI gesperrt.";
  return null;
}

// GET /api/agents?page=<open page>: the agents Ask AI offers there, and
// whether the workspace has any agent the person could ask in Ask AI at all
// (active, chat on, usable by them) – so the panel can say why the list is
// empty instead of hiding the picker (task 10.2). Names of agents the person
// may not use never leave the server.
export type AskAgentsAnswer = { agents: AskAgent[]; workspaceHasAgents: boolean };
export async function askAgents(user: Identity, openPageId: string): Promise<AskAgentsAnswer> {
  const none = { agents: [], workspaceHasAgents: false };
  if (await moduleOff("agents")) return none;
  const open = await one<Page>("SELECT * FROM pages WHERE id=?", openPageId);
  if (!open || open.deleted_at) return none;
  // The person must be able to read the open page at all.
  const { pageRole } = await import("../permissions");
  if (!(await pageRole(user, open))) throw new HttpError(404, "Seite nicht gefunden.");
  if (await aiGate(user, "agents", { workspaceId: open.workspace_id })) return none;
  const rows = await all<Page>("SELECT p.* FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.workspace_id=? AND a.status='active' AND p.deleted_at IS NULL ORDER BY p.title LIMIT 200", open.workspace_id);
  const out: AskAgent[] = [];
  let workspaceHasAgents = false;
  for (const agentPage of rows) {
    const agent = await loadAgent(agentPage.id);
    if (!agent) continue;
    if (!(await askRefusal(user, agentPage, agent, open.id))) {
      out.push({ id: agentPage.id, name: agent.name, handle: agent.handle, description: agent.description, icon: agentPage.icon || null });
      workspaceHasAgents = true;
      if (out.length >= 30) break;
      continue;
    }
    // Not for this page: does it count for the hint? Active, chat on, usable.
    if (!workspaceHasAgents && agent.status === "active" && agent.triggers.chat && (await mayUseAgent(user, agentPage, agent)).ok) workspaceHasAgents = true;
  }
  return { agents: out, workspaceHasAgents };
}
