// Agents over MCP (openspec add-agents task 12, design §9 "MCP" and §10;
// spec agent-triggers "Agents over MCP", agent-pages "Drafts and
// activation"): outside AI clients see the agents a person may use, ask
// them (`ask_agent`, and a prompt per agent named after its handle), read
// their runs, and save their setup – always as a Draft, like save_skill.
// The agent acts as the token's person with the token's scope (asking needs
// the token's "AI and transcription" permission, like every AI feature): anything
// but a write token mints a read run token, so change groups are Off
// (lib/agents/runs.ts, lib/agents/guard.ts). None of these tools has a
// tool group, so agents themselves never get them.
import { z } from "zod";
import { all, one } from "../db";
import { appUrl, HttpError } from "../auth";
import { command } from "../api";
import { aiGate } from "../ai/resolve";
import { moduleOff } from "../instance-modules";
import { pagesChanged } from "../workspace-live";
import { pageLocationHash } from "../page-location";
import { promptNames, usableSkills } from "../skills";
import type { Identity, Page } from "../types";
import type { ToolGroup } from "./types";
import { agentInput, loadAgent, mayUseAgent } from "./store";
import type { Agent } from "./types";

// The built-in prompts of lib/mcp.ts: their names come before skills and agents.
export const BUILTIN_PROMPTS = ["summarize_page", "plan_my_day", "setup_test_automation"];
// How long ask_agent waits for the answer before it answers with the run
// (FLOWPLAN_ASK_AGENT_WAIT_MS for tests).
const askWaitMs = () => Number(process.env.FLOWPLAN_ASK_AGENT_WAIT_MS) || 60_000;

const id = (what: string) => z.uuid().describe(what);
export type AgentMcpTool = { name: string; title: string; description: string; input: z.ZodObject; write: boolean; ai?: boolean; thirdParty?: boolean; group: ToolGroup | null; run: (user: Identity, args: never) => unknown };

type Found = { page: Page & { workspace_name: string }; agent: Agent };

// The agent pages of the person's workspaces (all states), by workspace and name.
async function agentPages(user: Identity, workspaceId?: string) {
  return await all<Page & { workspace_name: string }>(
    `SELECT p.*,w.name workspace_name FROM agents a JOIN pages p ON p.id=a.page_id JOIN workspaces w ON w.id=a.workspace_id
     WHERE p.deleted_at IS NULL AND a.workspace_id IN (SELECT workspace_id FROM members WHERE user_id=?)${workspaceId ? " AND a.workspace_id=?" : ""}
     ORDER BY w.name,w.id,p.title,p.id LIMIT 500`,
    ...(workspaceId ? [user.id, workspaceId] : [user.id]),
  );
}

// Whether the person's AI switches let agents run in this workspace.
async function agentsAllowed(user: Identity) {
  const cache = new Map<string, boolean>();
  return async (workspaceId: string) => {
    if (!cache.has(workspaceId)) cache.set(workspaceId, !(await aiGate(user, "agents", { workspaceId })));
    return cache.get(workspaceId)!;
  };
}

// Why ask_agent refuses this agent (null: it may be asked).
function askProblem(agent: Agent) {
  if (agent.status !== "active") return "Dieser Agent ist nicht aktiv.";
  if (!agent.triggers.mcp) return "Dieser Agent ist über MCP nicht erreichbar.";
  return null;
}

// The agents offered as prompts, by prompt name: active, MCP trigger on,
// usable by the person, agents allowed for them. A name a built-in prompt
// or a skill already has, or a handle met earlier in another workspace,
// stays with the first one.
export async function agentPrompts(user: Identity): Promise<Map<string, Found>> {
  const out = new Map<string, Found>();
  if (user.agentRun || (await moduleOff("agents"))) return out;
  const taken = new Set(BUILTIN_PROMPTS);
  if (!(await moduleOff("skills"))) for (const name of (await promptNames(await usableSkills(user))).keys()) taken.add(name);
  const allowed = await agentsAllowed(user);
  for (const page of await agentPages(user)) {
    const agent = await loadAgent(page.id);
    if (!agent || askProblem(agent) || taken.has(agent.handle) || out.has(agent.handle)) continue;
    if (!(await mayUseAgent(user, page, agent)).ok || !(await allowed(page.workspace_id))) continue;
    out.set(agent.handle, { page, agent });
  }
  return out;
}

export function agentPromptText(found: Found, message: string) {
  const who = `the Flowplan agent "${found.agent.name}" (@${found.agent.handle}, agent ID ${found.page.id})`;
  const ask = message.trim()
    ? `Ask ${who} with the ask_agent tool (agent: "${found.page.id}") this message:\n\n${message.trim()}`
    : `Ask the user what they want to ask ${who}, then pass it to the ask_agent tool (agent: "${found.page.id}").`;
  return `${ask}\n\nShow the user the agent's answer. Changes it suggests wait in Flowplan for the user to apply; do not apply them yourself. If the answer is not ready yet, read it later with get_agent_run.`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// An agent named by its page ID or its handle (with or without @).
async function findAgent(user: Identity, ref: string, workspaceId?: string): Promise<Found> {
  const wanted = ref.trim().replace(/^@/, "").toLowerCase();
  const pages = (await agentPages(user, workspaceId)).filter((p) => (UUID.test(wanted) ? p.id.toLowerCase() === wanted : true));
  const matches: Found[] = [];
  for (const page of pages) {
    const agent = await loadAgent(page.id);
    if (!agent || (!UUID.test(wanted) && agent.handle !== wanted)) continue;
    if (!(await mayUseAgent(user, page, agent)).ok) continue;
    matches.push({ page, agent });
  }
  if (!matches.length) throw new HttpError(404, "Agent nicht gefunden.");
  // One handle in several workspaces: an agent that can be asked wins over drafts and agents without MCP.
  const askable = matches.filter((m) => !askProblem(m.agent));
  if (matches.length > 1 && askable.length === 1) return askable[0];
  if (matches.length > 1) throw new HttpError(409, `Mehrere Agenten heißen @${wanted}: Gib workspaceId oder die ID des Agenten an (list_agents).`);
  return matches[0];
}

const agentUrl = (pageId: string, tab: "chat" | "setup" = "chat") => `${appUrl().replace(/\/$/, "")}/${pageLocationHash(tab === "chat" ? { pageId } : { pageId, tab })}`;

// What a run gives an MCP client: its state, answer, suggestions and changes.
async function runSummary(runId: string) {
  const { runsOf } = await import("./views");
  const row = await one<{ page_id: string; conversation_id: string | null; status: string; trigger: string; error: string | null }>(
    "SELECT page_id,conversation_id,status,trigger,error FROM agent_runs WHERE id=?",
    runId,
  );
  if (!row) throw new HttpError(404, "Lauf nicht gefunden.");
  const answer = (await one<{ content: string }>("SELECT content FROM agent_messages WHERE run_id=? AND role='assistant' ORDER BY created_at DESC LIMIT 1", runId))?.content ?? null;
  const r = (await runsOf([runId]))[runId];
  const suggestions = (r?.suggestions ?? []).map((s) => ({ id: s.id, tool: s.tool, summary: s.summary, state: s.state }));
  const open = suggestions.filter((s) => s.state === "open").length;
  return {
    runId,
    conversationId: row.conversation_id,
    trigger: row.trigger,
    status: row.status,
    answer,
    error: row.error,
    toolsUsed: (r?.steps ?? []).map((s) => ({ tool: s.tool, outcome: s.outcome })),
    suggestions,
    changes: (r?.steps ?? []).filter((s) => s.outcome === "applied").map((s) => ({ tool: s.tool, input: s.input })),
    note:
      row.status === "running"
        ? "The agent is still working. Call get_agent_run with this runId in a while for the answer."
        : open
          ? `${open} suggested change(s) wait for the user in Flowplan, on the agent's Chat tab: ${agentUrl(row.page_id)}. Do not apply them yourself.`
          : undefined,
  };
}

type AskArgs = { agent: string; message: string; conversationId?: string; workspaceId?: string };
async function askAgent(user: Identity, args: AskArgs) {
  const found = await findAgent(user, args.agent, args.workspaceId);
  const problem = askProblem(found.agent);
  if (problem) throw new HttpError(403, problem);
  const { startAgentTurn } = await import("./live");
  const started = await startAgentTurn(user, { pageId: found.page.id, message: args.message, conversationId: args.conversationId }, "mcp");
  pagesChanged([found.page.id]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([started.followed, new Promise<void>((resolve) => (timer = setTimeout(resolve, askWaitMs())))]);
  clearTimeout(timer);
  return { agent: { id: found.page.id, name: found.agent.name, handle: found.agent.handle }, ...(await runSummary(started.runId)) };
}

async function getAgentRun(user: Identity, args: { runId: string }) {
  const row = await one<{ page_id: string }>("SELECT page_id FROM agent_runs WHERE id=?", args.runId);
  if (!row) throw new HttpError(404, "Lauf nicht gefunden.");
  // The person it ran for, or an editor of the agent; hidden results stay hidden.
  const { agentRunDetail } = await import("./views");
  const detail = await agentRunDetail(user, row.page_id, args.runId);
  const summary = await runSummary(args.runId);
  return { agentId: row.page_id, ...detail, conversationId: summary.conversationId, changes: summary.changes, note: summary.note };
}

async function listAgents(user: Identity, args: { workspaceId?: string }) {
  if (await moduleOff("agents")) return { agents: [] };
  const prompts = new Map([...(await agentPrompts(user))].map(([name, f]) => [f.page.id, name]));
  const allowed = await agentsAllowed(user);
  const out = [];
  for (const page of await agentPages(user, args.workspaceId)) {
    const agent = await loadAgent(page.id);
    if (!agent) continue;
    const use = await mayUseAgent(user, page, agent);
    if (!use.ok) continue;
    const prompt = prompts.get(page.id);
    out.push({
      id: page.id,
      workspaceId: page.workspace_id,
      workspace: page.workspace_name,
      name: agent.name,
      handle: agent.handle,
      description: agent.description,
      status: agent.status,
      overMcp: agent.triggers.mcp,
      // Whether ask_agent answers (active, MCP trigger on, agents allowed for you).
      askable: !askProblem(agent) && (await allowed(page.workspace_id)),
      promptName: prompt ? `mcp__flowplan__${prompt}` : null,
      editable: use.editor,
      url: agentUrl(page.id, "setup"),
      // For editors: the setup, to change it with save_agent.
      ...(use.editor
        ? { setup: { instructions: agent.instructions, context: agent.context, model: agent.model, stepLimit: agent.stepLimit, tools: agent.tools, triggers: agent.triggers, access: agent.access, version: agent.version, updatedVia: agent.updatedVia } }
        : {}),
    });
  }
  return { agents: out };
}

const saveInput = agentInput.omit({ pageId: true, baseVersion: true }).extend({
  agentId: id("Agent ID to change (omit to create)").optional(),
  workspaceId: id("Workspace of a new agent").optional(),
  spaceId: id("Space of a new agent").optional(),
});
type SaveArgs = z.infer<typeof saveInput>;
async function saveAgent(user: Identity, args: SaveArgs) {
  const { agentId, workspaceId, spaceId, ...setup } = args;
  let pageId = agentId;
  if (!pageId) {
    if (!workspaceId || !spaceId || !setup.name) throw new HttpError(400, "Ein neuer Agent braucht workspaceId, spaceId und name.");
    pageId = ((await command(user, { action: "agent.create", workspaceId, spaceId, title: setup.name })) as { id: string }).id;
  }
  // A token save is always a Draft (lib/agents/store.ts), with a version
  // and an audit entry naming the API token.
  const saved = (await command(user, { action: "agent.update", pageId, ...setup })) as { pageId: string; version: number; status: string; handle: string };
  return {
    id: saved.pageId,
    version: saved.version,
    status: saved.status,
    handle: saved.handle,
    url: agentUrl(saved.pageId, "setup"),
    note: "Saved as a DRAFT: it answers nobody but its editors and runs on no trigger. Ask the user to review it and activate it in Flowplan (Setup → Activate); an API token cannot activate an agent.",
  };
}

export const agentTools: AgentMcpTool[] = [
  {
    name: "list_agents",
    title: "List agents",
    description:
      "The Flowplan agents you may use (drafts too, for their editors): id, handle, status, whether ask_agent answers (askable: active and “Over MCP” on in its Setup) and the prompt name. Editors also get the setup, to change it with save_agent.",
    input: z.object({ workspaceId: id("Only agents of this workspace").optional() }),
    write: false,
    thirdParty: true,
    group: null,
    run: listAgents as AgentMcpTool["run"],
  },
  {
    name: "ask_agent",
    title: "Ask an agent",
    description:
      "Gives a Flowplan agent a message and returns its answer. The agent acts as you, inside its context and with its tools; with a read token it only reads. Changes it suggests wait for you in Flowplan (it never applies them here). Waits up to 60 seconds; a longer run answers with status “running” – then read it with get_agent_run. Continue a conversation with conversationId. Only active agents with “Over MCP” switched on in their Setup; the token needs the permission “AI and transcription”.",
    input: z.object({
      agent: z.string().min(1).max(200).describe("The agent's ID or handle (@release-qa), from list_agents"),
      message: z.string().trim().min(1).max(20_000).describe("What to ask or tell the agent"),
      conversationId: id("Continue this conversation (from an earlier answer)").optional(),
      workspaceId: id("The workspace, when several have an agent with this handle").optional(),
    }),
    write: false,
    // Runs a model: the token needs "AI and transcription", like the other AI tools.
    ai: true,
    thirdParty: true,
    group: null,
    run: askAgent as AgentMcpTool["run"],
  },
  {
    name: "get_agent_run",
    title: "Read an agent run",
    description:
      "One run of an agent: its state, the request, the answer, the tools it used, its suggestions and changes. The person it ran for and editors of the agent; results from pages you may not read stay hidden.",
    input: z.object({ runId: id("Run ID from ask_agent") }),
    write: false,
    thirdParty: true,
    group: null,
    run: getAgentRun as AgentMcpTool["run"],
  },
  {
    name: "save_agent",
    title: "Create or change an agent",
    description:
      "Without agentId: creates an agent in a space (workspaceId, spaceId, name). With agentId: changes the fields you pass and keeps the previous version. Always saved as a DRAFT – a change to an active agent takes it offline – until the user activates it in Flowplan; tell them so. Fields as in the agent's Setup: instructions (Markdown), context {mode: space|pages|spaces, pageIds, spaceIds}, tools per group (read, tests: off|allowed; records, pages, comments, workflows: off|ask|allowed), triggers {chat, mention, workflow, mcp, schedule}, access {mode: readers|editors|selected, keys}, stepLimit 5|10|25. Editors of the space only.",
    input: saveInput,
    write: true,
    group: null,
    run: saveAgent as AgentMcpTool["run"],
  },
];
