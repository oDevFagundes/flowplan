// Agents in the Ask AI panel (lib/agents/ask.ts, openspec add-agents task
// 10.1, spec agent-triggers "Agents in the Ask AI panel"): the picker lists
// the active agents the person may use whose context includes the open
// page; a picked agent answers through its chat route with the trigger
// "ask", and the conversation is the one on the agent's Chat tab.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeRuntime } from "./helpers/fake-agents-runtime";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-ask-"));
process.env.APP_URL = "https://flowplan.example.test";
delete process.env.FLOWPLAN_AI;
const fake = await startFakeRuntime();
process.env.AGENTS_URL = fake.url;
process.env.AGENTS_SERVICE_TOKEN = fake.token;
after(() => fake.close());

const { run, one, id } = await import("../lib/db");
const { createWorkspace, createPage } = await import("../lib/seed");
const { identityFromToken } = await import("../lib/auth");
const { command } = await import("../lib/api");
const { askAgents } = await import("../lib/agents/ask");
const { agentChatResponse } = await import("../lib/agents/http");
const { agentConversations } = await import("../lib/agents/views");
import type { Identity } from "../lib/types";

async function person(name: string, groups: string[] = []): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, JSON.stringify(groups), Date.now() + 3600_000);
  return (await identityFromToken(token))!;
}
const admin = await person("Ada", ["flowplan-admins"]);
const paulo = await person("Paulo");
const cleo = await person("Cleo");
await command(admin, { action: "admin.ai", settings: { enabled: true, guests: true, semanticSearch: false, provider: { kind: "ollama", baseUrl: "http://127.0.0.1:9", model: "chat", embeddingModel: "embed" } } });
const wid = await createWorkspace(paulo.id, "Release app");
await run("INSERT INTO members VALUES(?,?,?)", wid, cleo.id, "viewer");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const plan = await createPage(wid, space, paulo.id, "Complaints test plan");
const outside = await createPage(wid, space, paulo.id, "Marketing ideas");

async function newAgent(title: string, update: Record<string, unknown> = {}, activate = true) {
  const pageId = ((await command(paulo, { action: "agent.create", workspaceId: wid, spaceId: space, title })) as { id: string }).id;
  await command(paulo, { action: "agent.update", pageId, context: { mode: "pages", pageIds: [plan] }, ...update });
  if (activate) await command(paulo, { action: "agent.activate", pageId });
  return pageId;
}
const qa = await newAgent("Release QA assistant");
const draft = await newAgent("Draft helper", {}, false);
const noChat = await newAgent("Silent one", { triggers: { chat: false } });
const editorsOnly = await newAgent("Editors only", { access: { mode: "editors", keys: [] } });
const wholeSpace = await newAgent("Space wide", { context: { mode: "space", pageIds: [], spaceIds: [] } });

async function readSse(res: Response) {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((b) => b.includes("data: "))
    .map((b) => JSON.parse(/^data: (.*)$/m.exec(b)![1]) as Record<string, unknown> & { type: string });
}

test("the picker lists active agents the person may use whose context holds the open page", async () => {
  const names = (await askAgents(paulo, plan)).agents.map((a) => a.name).sort();
  assert.deepEqual(names, ["Editors only", "Release QA assistant", "Space wide"]);
  // Outside the selected pages: only the agent of the whole space.
  assert.deepEqual((await askAgents(paulo, outside)).agents.map((a) => a.name), ["Space wide"]);
  // A reader: not the agent for editors only.
  assert.deepEqual((await askAgents(cleo, plan)).agents.map((a) => a.name).sort(), ["Release QA assistant", "Space wide"]);
});

test("a picked agent answers through its chat route; the conversation is on its Chat tab, trigger Ask AI", async () => {
  fake.state.requests.length = 0;
  const res = await agentChatResponse(cleo, qa, { message: "Which cases are blocked?", via: "ask", openPageId: plan }, new AbortController().signal);
  const events = await readSse(res);
  assert.deepEqual(events.map((e) => e.type), ["run", "text", "text", "text", "done"]);
  const runId = String(events[0].runId);
  const runRow = await one<{ trigger: string; acting_user_id: string; conversation_id: string }>("SELECT trigger,acting_user_id,conversation_id FROM agent_runs WHERE id=?", runId);
  assert.equal(runRow?.trigger, "ask");
  assert.equal(runRow?.acting_user_id, cleo.id);
  // The same conversation shows on the agent page's Chat tab.
  const { conversations } = await agentConversations(cleo, qa);
  assert.equal(conversations[0].id, runRow?.conversation_id);
  assert.equal(conversations[0].id, String(events[0].conversationId));
  // The agent is told which page is open.
  const body = fake.state.runs.get(runId)!.body as { context: { trigger: string; description: string } };
  assert.equal(body.context.trigger, "ask");
  assert.match(body.context.description, /Complaints test plan/);
  // A second question continues that conversation.
  const again = await readSse(await agentChatResponse(cleo, qa, { message: "And DEF-209?", via: "ask", openPageId: plan, conversationId: runRow!.conversation_id }, new AbortController().signal));
  assert.equal(again[0].conversationId, runRow!.conversation_id);
});

test("Ask AI refuses an open page outside the context, a draft for others, and an agent with chat off", async () => {
  const starts = fake.state.starts;
  await assert.rejects(agentChatResponse(cleo, qa, { message: "Hi", via: "ask", openPageId: outside }, new AbortController().signal), (e: { status?: number }) => e.status === 403);
  await assert.rejects(agentChatResponse(paulo, noChat, { message: "Hi", via: "ask", openPageId: plan }, new AbortController().signal), (e: { status?: number }) => e.status === 403);
  await assert.rejects(agentChatResponse(cleo, draft, { message: "Hi", via: "ask", openPageId: plan }, new AbortController().signal), (e: { status?: number }) => e.status === 403);
  await assert.rejects(agentChatResponse(cleo, editorsOnly, { message: "Hi", via: "ask", openPageId: plan }, new AbortController().signal), (e: { status?: number }) => e.status === 403);
  assert.equal(fake.state.starts, starts);
});

// Task 10.2: the panel says why the list is empty instead of hiding the picker.
test("workspaceHasAgents: agents elsewhere but none for this page, none at all, and agents the person may not use", async () => {
  // A page in another space: no agent's context holds it, but the workspace has agents.
  const otherSpace = id();
  await run("INSERT INTO spaces(id,workspace_id,name) VALUES(?,?,?)", otherSpace, wid, "Sales");
  const elsewhere = await createPage(wid, otherSpace, paulo.id, "Sales notes");
  assert.deepEqual(await askAgents(paulo, elsewhere), { agents: [], workspaceHasAgents: true });
  assert.equal((await askAgents(paulo, plan)).workspaceHasAgents, true);
  // A workspace without agents.
  const empty = await createWorkspace(paulo.id, "No agents here");
  const emptySpace = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", empty))!.id;
  assert.deepEqual(await askAgents(paulo, await createPage(empty, emptySpace, paulo.id, "Notes")), { agents: [], workspaceHasAgents: false });
  // Only an agent for editors: it counts for the editor, not for the reader.
  const ws = await createWorkspace(paulo.id, "Editors' agents");
  await run("INSERT INTO members VALUES(?,?,?)", ws, cleo.id, "viewer");
  const wsSpace = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", ws))!.id;
  const inside = await createPage(ws, wsSpace, paulo.id, "Inside");
  const outsidePage = await createPage(ws, wsSpace, paulo.id, "Outside");
  const editorsAgent = ((await command(paulo, { action: "agent.create", workspaceId: ws, spaceId: wsSpace, title: "Editors helper" })) as { id: string }).id;
  await command(paulo, { action: "agent.update", pageId: editorsAgent, context: { mode: "pages", pageIds: [inside] }, access: { mode: "editors", keys: [] } });
  await command(paulo, { action: "agent.activate", pageId: editorsAgent });
  assert.deepEqual(await askAgents(paulo, outsidePage), { agents: [], workspaceHasAgents: true });
  assert.deepEqual(await askAgents(cleo, outsidePage), { agents: [], workspaceHasAgents: false });
  assert.deepEqual(await askAgents(cleo, inside), { agents: [], workspaceHasAgents: false });
  // A draft or an agent with chat off does not count either.
  await command(paulo, { action: "agent.update", pageId: editorsAgent, access: { mode: "readers", keys: [] }, triggers: { chat: false } });
  await command(paulo, { action: "agent.activate", pageId: editorsAgent });
  assert.equal((await askAgents(cleo, outsidePage)).workspaceHasAgents, false);
});
