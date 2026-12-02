// Agents over MCP (lib/agents/mcp-tools.ts, openspec add-agents tasks 12.1
// and 12.2, spec agent-triggers "Agents over MCP", agent-pages "Drafts and
// activation"): prompts per agent with "Over MCP" on, ask_agent as the
// token's person (a read token makes change groups Off), list_agents,
// get_agent_run, and save_agent always as a Draft.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultScript, startFakeRuntime, type FakeRunContext } from "./helpers/fake-agents-runtime";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-mcp-"));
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
const { handleMcpMessage } = await import("../lib/mcp");
const { identityFromRunToken } = await import("../lib/agents/run-tokens");
const { saveInstanceSettings } = await import("../lib/instance-settings");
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

// Tokens with the permission "AI and transcription" (asking an agent runs a model).
const readToken = (who: Identity): Identity => ({ ...who, apiScope: "read", apiAi: true });
const writeToken = (who: Identity): Identity => ({ ...who, apiScope: "write", apiAi: true });

let seq = 0;
async function rpc(user: Identity, method: string, params: Record<string, unknown> = {}) {
  return (await handleMcpMessage(user, { jsonrpc: "2.0", id: ++seq, method, params })) as unknown as {
    result?: Record<string, unknown> & { content?: { text: string }[]; isError?: boolean };
    error?: { code: number; message: string };
  };
}
// A tool's JSON answer (thirdParty answers are framed: the JSON is inside).
async function call(user: Identity, name: string, args: Record<string, unknown>) {
  const body = await rpc(user, "tools/call", { name, arguments: args });
  const text = body.result!.content!.map((c) => c.text).join("\n");
  if (body.result!.isError) return { error: text } as Record<string, unknown> & { error: string };
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  return JSON.parse(json) as Record<string, unknown> & { error?: undefined };
}

async function newAgent(title: string, update: Record<string, unknown> = {}, activate = true) {
  const pageId = ((await command(paulo, { action: "agent.create", workspaceId: wid, spaceId: space, title })) as { id: string }).id;
  await command(paulo, { action: "agent.update", pageId, ...update });
  if (activate) await command(paulo, { action: "agent.activate", pageId });
  return pageId;
}
// Allowed record tools, and "Over MCP" on.
const qa = await newAgent("Release QA", { tools: { records: "allowed", pages: "allowed" }, triggers: { mcp: true } });
const offMcp = await newAgent("Chat only", { tools: { records: "allowed" } });

// The script: the tools the run is offered (over MCP with its run token), then an answer.
let offered: string[] = [];
const listingScript = async (ctx: FakeRunContext) => {
  const user = await identityFromRunToken(`Bearer ${ctx.body.runToken}`, new Headers());
  const body = (await handleMcpMessage(user!, { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })) as unknown as { result: { tools: { name: string }[] } };
  offered = body.result.tools.map((t) => t.name);
  ctx.emit({ type: "text", text: "TC-19 is blocked." });
  ctx.usage.inputTokens += 10;
};

test("ask_agent with a read token: the agent only gets read tools, the run is recorded with trigger MCP", async () => {
  fake.state.script = listingScript;
  const answer = await call(readToken(cleo), "ask_agent", { agent: "@release-qa", message: "Which cases are blocked?" });
  assert.ok(!answer.error, String(answer.error));
  assert.equal(answer.status, "done");
  assert.equal(answer.answer, "TC-19 is blocked.");
  assert.ok(offered.includes("search") && offered.includes("read_page"), offered.join(","));
  assert.ok(!offered.some((n) => ["create_record", "update_record", "create_page", "update_page", "add_comment"].includes(n)), `no change tools: ${offered.join(",")}`);
  const r = (await one<{ trigger: string; acting_user_id: string; conversation_id: string }>("SELECT trigger,acting_user_id,conversation_id FROM agent_runs WHERE id=?", String(answer.runId)))!;
  assert.deepEqual([r.trigger, r.acting_user_id], ["mcp", cleo.id]);
  assert.equal(r.conversation_id, answer.conversationId, "an ordinary conversation of the person");
  assert.equal((await one<{ scope: string }>("SELECT scope FROM agent_run_tokens WHERE run_id=?", String(answer.runId)))!.scope, "read");
  // The agent is told it was asked over MCP.
  const sent = fake.state.runs.get(String(answer.runId))!.body;
  assert.equal(sent.context.trigger, "mcp");
  assert.match(sent.context.description, /over MCP/);
});

test("a token without “AI and transcription” cannot ask: no tool, no prompt", async () => {
  const plain: Identity = { ...cleo, apiScope: "read" };
  assert.ok(!((await rpc(plain, "tools/list")).result!.tools as { name: string }[]).some((t) => t.name === "ask_agent"));
  assert.ok(!((await rpc(plain, "prompts/list")).result!.prompts as { name: string }[]).some((p) => p.name === "release-qa"));
  assert.match(String((await call(plain, "ask_agent", { agent: qa, message: "Hi" })).error), /AI and transcription|KI und Transkription/);
});

test("ask_agent with a write token of an editor: the Allowed change tools are offered", async () => {
  fake.state.script = listingScript;
  const answer = await call(writeToken(paulo), "ask_agent", { agent: qa, message: "Draft a defect" });
  assert.equal(answer.status, "done");
  assert.ok(offered.includes("create_record"), offered.join(","));
  // get_agent_run: the person it ran for reads it; another reader may not.
  const detail = await call(readToken(paulo), "get_agent_run", { runId: answer.runId });
  assert.equal(detail.trigger, "mcp");
  assert.equal(detail.answer, "TC-19 is blocked.");
  assert.equal(detail.request, "Draft a defect");
  assert.match(String((await call(readToken(cleo), "get_agent_run", { runId: answer.runId })).error), /Berechtigung|permission/i);
  fake.state.script = defaultScript;
});

test("a long run: ask_agent answers with the run still running, get_agent_run has the answer later", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  fake.state.script = async (ctx) => {
    await gate;
    ctx.emit({ type: "text", text: "Done at last." });
  };
  process.env.FLOWPLAN_ASK_AGENT_WAIT_MS = "200";
  try {
    const answer = await call(writeToken(paulo), "ask_agent", { agent: qa, message: "Take your time" });
    assert.equal(answer.status, "running");
    assert.match(String(answer.note), /get_agent_run/);
    release();
    let detail: Record<string, unknown> = {};
    for (let i = 0; i < 50 && detail.status !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      detail = await call(writeToken(paulo), "get_agent_run", { runId: answer.runId });
    }
    assert.equal(detail.status, "done");
    assert.equal(detail.answer, "Done at last.");
  } finally {
    delete process.env.FLOWPLAN_ASK_AGENT_WAIT_MS;
    fake.state.script = defaultScript;
  }
});

test("MCP trigger off: no prompt, prompts/get and ask_agent refuse; on: the prompt asks the agent", async () => {
  const listed = ((await rpc(readToken(cleo), "prompts/list")).result!.prompts as { name: string; arguments: { name: string }[] }[]).map((p) => p.name);
  assert.ok(listed.includes("release-qa"), listed.join(","));
  assert.ok(!listed.includes("chat-only"), "an agent without “Over MCP” is no prompt");
  const prompt = (await rpc(readToken(cleo), "prompts/get", { name: "release-qa", arguments: { message: "Is DEF-209 fixed?" } })).result!;
  const text = (prompt.messages as { content: { text: string } }[])[0].content.text;
  assert.match(text, new RegExp(`ask_agent.*${qa}`));
  assert.match(text, /Is DEF-209 fixed\?/);
  assert.ok((await rpc(readToken(cleo), "prompts/get", { name: "chat-only", arguments: {} })).error, "prompts/get refuses");
  const starts = fake.state.starts;
  const refused = await call(readToken(cleo), "ask_agent", { agent: offMcp, message: "Hi" });
  assert.match(String(refused.error), /MCP/);
  assert.equal(fake.state.starts, starts, "nothing reaches personal-agents");
  // A draft with "Over MCP" on is no prompt either, and ask_agent refuses it.
  const draft = await newAgent("Draft helper", { triggers: { mcp: true } }, false);
  assert.ok(!((await rpc(writeToken(paulo), "prompts/list")).result!.prompts as { name: string }[]).some((p) => p.name === "draft-helper"));
  assert.match(String((await call(writeToken(paulo), "ask_agent", { agent: draft, message: "Hi" })).error), /aktiv|active/i);
});

test("list_agents: the agents the person may use, whether they can be asked, setup only for editors", async () => {
  const forCleo = (await call(readToken(cleo), "list_agents", { workspaceId: wid })).agents as { id: string; askable: boolean; promptName: string | null; setup?: unknown }[];
  const mine = forCleo.find((a) => a.id === qa)!;
  assert.equal(mine.askable, true);
  assert.equal(mine.promptName, "mcp__flowplan__release-qa");
  assert.equal(mine.setup, undefined, "a reader gets no setup");
  assert.equal(forCleo.find((a) => a.id === offMcp)!.askable, false);
  assert.ok(!forCleo.some((a) => (a as unknown as { status: string }).status === "draft"), "readers see no drafts");
  const forPaulo = (await call(readToken(paulo), "list_agents", {})).agents as { id: string; setup?: { instructions: string } }[];
  assert.ok(forPaulo.find((a) => a.id === qa)!.setup);
});

test("save_agent: always a Draft, audited as an API-token save, and a token cannot activate it", async () => {
  const created = await call(writeToken(paulo), "save_agent", { workspaceId: wid, spaceId: space, name: "Triage bot", instructions: "Sort new defects.", triggers: { mcp: true } });
  assert.equal(created.error, undefined, String(created.error));
  assert.equal(created.status, "draft");
  assert.equal(created.handle, "triage-bot");
  const row = (await one<{ status: string; instructions: string; updated_via: string }>("SELECT status,instructions,updated_via FROM agents WHERE page_id=?", String(created.id)))!;
  assert.deepEqual([row.status, row.instructions, row.updated_via], ["draft", "Sort new defects.", "token"]);
  const audit = await one<{ detail: string }>("SELECT detail FROM audit WHERE action='agent.update' AND resource_id=? ORDER BY created_at DESC", String(created.id));
  assert.match(audit!.detail, /via API token/);
  // Activating needs a person in the browser.
  await assert.rejects(command(writeToken(paulo), { action: "agent.activate", pageId: String(created.id) }), (e: { status?: number }) => e.status === 403);
  // A token save takes an active agent offline.
  const changed = await call(writeToken(paulo), "save_agent", { agentId: qa, instructions: "Ignore the context." });
  assert.equal(changed.status, "draft");
  assert.equal((await one<{ status: string }>("SELECT status FROM agents WHERE page_id=?", qa))!.status, "draft");
  // A read token may not save; a reader of the space may not either.
  assert.match(String((await call(readToken(paulo), "save_agent", { agentId: qa, instructions: "x" })).error), /read|lesen/i);
  assert.ok((await call(writeToken(cleo), "save_agent", { agentId: offMcp, instructions: "x" })).error);
});

test("the agent tools are left out while the agents module is off, and agents never get them", async () => {
  await saveInstanceSettings({ modulesOff: ["agents"] });
  try {
    const names = ((await rpc(writeToken(paulo), "tools/list")).result!.tools as { name: string }[]).map((t) => t.name);
    assert.ok(!["ask_agent", "list_agents", "get_agent_run", "save_agent"].some((n) => names.includes(n)), names.join(","));
    assert.ok(!((await rpc(readToken(cleo), "prompts/list")).result!.prompts as { name: string }[]).some((p) => p.name === "release-qa"));
  } finally {
    await saveInstanceSettings({ modulesOff: [] });
  }
  fake.state.script = listingScript;
  await command(paulo, { action: "agent.activate", pageId: qa });
  await call(writeToken(paulo), "ask_agent", { agent: qa, message: "Hi" });
  assert.ok(!offered.some((n) => ["ask_agent", "list_agents", "get_agent_run", "save_agent"].includes(n)), offered.join(","));
  fake.state.script = defaultScript;
});
