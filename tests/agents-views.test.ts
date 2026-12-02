// What the agent page's tabs read (lib/agents/views.ts, openspec add-agents
// tasks 5.2, 6.1, 6.2, 7.2): a person's own conversations with their runs,
// steps and suggestions; the models with the "no longer offered" warning;
// the access choices; the versions; and for editors the Activity totals,
// runs and run detail, where a result the viewer may not read is hidden.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultScript, startFakeRuntime, type FakeRunContext, type FakeScript } from "./helpers/fake-agents-runtime";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-views-"));
process.env.APP_URL = "https://flowplan.example.test";
process.env.FLOWPLAN_AI_REQUESTS_PER_HOUR = "100000";
delete process.env.FLOWPLAN_AI;
const fake = await startFakeRuntime();
process.env.AGENTS_URL = fake.url;
process.env.AGENTS_SERVICE_TOKEN = fake.token;
after(() => fake.close());

const { run, one, id } = await import("../lib/db");
const { createWorkspace, createPage } = await import("../lib/seed");
const { identityFromToken } = await import("../lib/auth");
const { command } = await import("../lib/api");
const { startAgentRun } = await import("../lib/agents/runs");
const { followRun } = await import("../lib/agents/follower");
const { handleMcpMessage } = await import("../lib/mcp");
const { identityFromRunToken } = await import("../lib/agents/run-tokens");
const views = await import("../lib/agents/views");
const { agentGet } = await import("../lib/agents/http");
import type { Identity } from "../lib/types";

async function person(name: string, groups: string[] = []): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, JSON.stringify(groups), Date.now() + 3600_000);
  return (await identityFromToken(token))!;
}
const status = (e: unknown) => (e as { status?: number }).status;

const admin = await person("Ada", ["flowplan-admins"]);
const marta = await person("Marta"),
  ben = await person("Ben"),
  cleo = await person("Cleo");
await command(admin, { action: "admin.ai", settings: { enabled: true, guests: true, semanticSearch: false, provider: { kind: "ollama", baseUrl: "http://127.0.0.1:9", model: "chat", embeddingModel: "embed" } } });
const wid = await createWorkspace(marta.id, "Complaints app");
await run("INSERT INTO members VALUES(?,?,?)", wid, ben.id, "editor");
await run("INSERT INTO members VALUES(?,?,?)", wid, cleo.id, "viewer");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const plan = await createPage(wid, space, marta.id, "Complaints test plan");
const defects = await createPage(wid, space, marta.id, "Defects", "database");
// Marta's private space: Ben may not read what lies there.
const priv = id();
await run("INSERT INTO spaces(id,workspace_id,name,icon,visibility,owner_id) VALUES(?,?,?,?,?,?)", priv, wid, "Private", "", "private", marta.id);
const secret = await createPage(wid, priv, marta.id, "Salaries");
const fields = JSON.parse((await one<{ fields: string }>("SELECT fields FROM databases WHERE page_id=?", defects))!.fields) as { id: string; name: string }[];

const agentPage = ((await command(marta, { action: "agent.create", workspaceId: wid, spaceId: space, title: "Release QA assistant" })) as { id: string }).id;
await command(marta, { action: "agent.update", pageId: agentPage, context: { mode: "spaces", spaceIds: [priv] }, tools: { records: "ask" } });
await command(marta, { action: "agent.activate", pageId: agentPage });

let rpc = 0;
async function callTool(ctx: FakeRunContext, name: string, args: Record<string, unknown>) {
  const callId = `c${++rpc}`;
  ctx.emit({ type: "tool-call", callId, tool: name, input: args });
  const user = (await identityFromRunToken(`Bearer ${ctx.body.runToken}`, new Headers()))!;
  const answer = (await handleMcpMessage(user, { jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } })) as unknown as {
    result: { content: { text: string }[]; isError?: boolean; structuredContent?: { flowplanSuggestion?: { id: string; summary: string } } };
  };
  const text = answer.result.content.map((c) => c.text).join("\n");
  ctx.emit({ type: "tool-result", callId, tool: name, preview: text.slice(0, 200) });
  const s = answer.result.structuredContent?.flowplanSuggestion;
  if (s) ctx.emit({ type: "suggestion", callId, tool: name, suggestionId: s.id, summary: s.summary });
  return { text, error: !!answer.result.isError, suggestion: s };
}
async function turn(user: Identity, message: string, script: FakeScript, conversationId?: string) {
  fake.state.script = script;
  const started = await startAgentRun(user, { pageId: agentPage, message, conversationId });
  const followed = await followRun(started.runId, { retryMs: 20 });
  fake.state.script = defaultScript;
  assert.notEqual(followed.status, "error");
  return started;
}

test("conversations: only the person's own, with runs, steps, suggestions and the applied change's link", async () => {
  const r = await turn(ben, "What failed?", async (ctx) => {
    assert.equal((await callTool(ctx, "read_page", { pageId: plan })).error, false);
    const s = await callTool(ctx, "create_record", { databaseId: defects, properties: { [fields[0].name]: "TC-12 fails" } });
    assert.ok(s.suggestion);
    await callTool(ctx, "create_record", { databaseId: defects, properties: { [fields[0].name]: "TC-30 fails" } });
    ctx.emit({ type: "text", text: "Two cases failed." });
  });
  const list = await views.agentConversations(ben, agentPage);
  assert.deepEqual(list.conversations.map((c) => c.id), [r.conversationId]);
  assert.equal(list.conversations[0].title, "What failed?");
  // Marta does not see Ben's conversation, even as the agent's owner.
  assert.equal((await views.agentConversations(marta, agentPage)).conversations.length, 0);
  await assert.rejects(views.agentConversation(marta, agentPage, r.conversationId), (e) => status(e) === 404);

  const conv = await views.agentConversation(ben, agentPage, r.conversationId);
  assert.deepEqual(conv.messages.map((m) => [m.role, m.content]), [["user", "What failed?"], ["assistant", "Two cases failed."]]);
  const runView = conv.runs[r.runId];
  assert.equal(runView.status, "done");
  assert.deepEqual(runView.steps.map((s) => [s.tool, s.outcome]), [["read_page", "ok"], ["create_record", "suggested"], ["create_record", "suggested"]]);
  assert.equal(runView.suggestions.length, 2);
  assert.ok(runView.suggestions.every((s) => s.state === "open" && s.summary && s.where.includes("Defects")), JSON.stringify(runView.suggestions));

  await command(ben, { action: "agent.suggestion.apply", suggestionId: runView.suggestions[0].id });
  await command(ben, { action: "agent.suggestion.discard", suggestionId: runView.suggestions[1].id });
  const after = (await views.agentConversation(ben, agentPage, r.conversationId)).runs[r.runId].suggestions;
  assert.deepEqual(after.map((s) => s.state), ["applied", "discarded"]);
  assert.equal(after[0].link?.pageId, defects);
  assert.ok(after[0].link?.rowId && (await one("SELECT 1 FROM rows WHERE id=? AND page_id=?", after[0].link.rowId, defects)), "links the created record");
  // Through the route as well.
  assert.equal(((await agentGet(ben, agentPage, ["conversations"])) as { conversations: unknown[] }).conversations.length, 1);
  assert.equal(await agentGet(ben, agentPage, ["nothing"]), undefined);
});

test("models: the runtime's list, a chosen model no longer offered, an unreachable runtime", async () => {
  let m = await views.agentModels(marta, agentPage);
  assert.equal(m.available, true);
  assert.equal(m.defaultModel, "google:gemini-flash-lite-latest");
  assert.equal(m.missing, null);
  await run("UPDATE agents SET model='anthropic:gone' WHERE page_id=?", agentPage);
  m = await views.agentModels(marta, agentPage);
  assert.equal(m.missing, "anthropic:gone");
  // The agent then answers with the runtime's default model.
  const r = await turn(marta, "Still there?", async (ctx) => {
    assert.equal(ctx.body.agent.model, "google:gemini-flash-lite-latest");
    ctx.emit({ type: "text", text: "Yes." });
  });
  assert.equal((await one<{ model: string }>("SELECT model FROM agent_runs WHERE id=?", r.runId))!.model, "google:gemini-flash-lite-latest");
  await run("UPDATE agents SET model=NULL WHERE page_id=?", agentPage);
  const url = process.env.AGENTS_URL;
  process.env.AGENTS_URL = "http://127.0.0.1:9";
  try {
    m = await views.agentModels(marta, agentPage);
    assert.equal(m.available, false);
    assert.deepEqual(m.models, []);
  } finally {
    process.env.AGENTS_URL = url;
  }
});

test("choices and versions: editors only; versions name who saved them", async () => {
  const choices = await views.agentChoices(marta, agentPage);
  assert.deepEqual(choices.people.map((p) => p.name).sort(), ["Ben", "Cleo", "Marta"]);
  await assert.rejects(views.agentChoices(cleo, agentPage), (e) => status(e) === 403);
  const versions = await views.agentVersionList(marta, agentPage);
  assert.ok(versions.versions.length >= 3);
  assert.equal(versions.versions[0].savedBy, "Marta");
  assert.equal(versions.versions[0].savedVia, "browser");
  assert.equal((versions.versions[0].snapshot as { status: string }).status, "active");
  await command(marta, { action: "agent.update", pageId: agentPage, access: { mode: "selected", keys: [`user:${ben.id}`] } });
  assert.deepEqual(await views.agentAccessNames([`user:${ben.id}`, "dir:QA"]), ["Ben", "QA"]);
  await command(marta, { action: "agent.update", pageId: agentPage, access: { mode: "readers", keys: [] } });
});

test("activity: totals of 30 days, runs, and a result the editor may not read hidden", async () => {
  // Marta's run read her private page; Ben, an editor of the agent, may not read it.
  const r = await turn(marta, "Summarize salaries", async (ctx) => {
    assert.equal((await callTool(ctx, "read_page", { pageId: secret })).error, false);
    assert.equal((await callTool(ctx, "read_page", { pageId: plan })).error, false);
    ctx.emit({ type: "text", text: "Done." });
    ctx.usage.inputTokens += 1000;
  });
  // A run older than 30 days counts in the list, not in the totals.
  const old = id();
  await run("INSERT INTO agent_runs(id,page_id,trigger,acting_user_id,status,tokens_in,started_at) VALUES(?,?,?,?,?,?,?)", old, agentPage, "chat", ben.id, "limit", 5000, Date.now() - 40 * 24 * 3600_000);

  const activity = await views.agentActivity(ben, agentPage);
  assert.equal(activity.totals.conversations, 3);
  assert.equal(activity.totals.runs, 3);
  assert.equal(activity.totals.applied, 1);
  assert.equal(activity.totals.waiting, 0);
  assert.ok(activity.totals.tokens >= 1000 && activity.totals.tokens < 5000, String(activity.totals.tokens));
  assert.deepEqual(activity.runs.map((x) => x.id).slice(0, 1), [r.runId]);
  assert.equal(activity.runs[0].request, "Summarize salaries");
  assert.equal(activity.runs[0].person, "Marta");
  assert.equal(activity.runs[0].tools, 2);
  assert.equal(activity.runs.at(-1)!.status, "limit");
  // Not for people who only read the agent.
  await assert.rejects(views.agentActivity(cleo, agentPage), (e) => status(e) === 403);

  const forBen = await views.agentRunDetail(ben, agentPage, r.runId);
  assert.equal(forBen.request, "Summarize salaries");
  assert.equal(forBen.answer, "Done.");
  const [hidden, shown] = forBen.steps;
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.result, null);
  assert.equal(shown.hidden, false);
  assert.match(shown.result!, /Complaints test plan|FLOWPLAN-CONTENT/);
  // Marta may read both.
  const forMarta = await views.agentRunDetail(marta, agentPage, r.runId);
  assert.ok(forMarta.steps.every((s) => !s.hidden));
  // Cleo is neither the person nor an editor.
  await assert.rejects(views.agentRunDetail(cleo, agentPage, r.runId), (e) => status(e) === 403);
  assert.equal(await views.agentRunCount(agentPage), 3);
});
