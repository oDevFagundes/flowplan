// The workflow step "Ask agent" (node ai.agent, openspec add-agents task
// 11.1, spec agent-triggers "Workflow step") with a fake personal-agents
// (tests/helpers/fake-agents-runtime.ts): after a test import (a new record
// in "Test runs") the workflow gives the agent a task with a placeholder; the
// agent runs as the workflow's person through the background queue
// (lib/agents/jobs.ts), its suggested defects and its answer go to the next
// step, and the run is recorded with the trigger "workflow". A workflow test
// run makes no change even with change tools Allowed (lib/agents/guard.ts).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeRuntime, type FakeRunContext } from "./helpers/fake-agents-runtime";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-workflow-"));
process.env.APP_URL = "https://flowplan.example.test";
process.env.FLOWPLAN_AI_REQUESTS_PER_HOUR = "100000";
delete process.env.FLOWPLAN_AI;
const fake = await startFakeRuntime();
process.env.AGENTS_URL = fake.url;
process.env.AGENTS_SERVICE_TOKEN = fake.token;
after(() => fake.close());

const { one, all } = await import("../lib/db");
const { handleMcpMessage } = await import("../lib/mcp");
const { identityFromRunToken } = await import("../lib/agents/run-tokens");
const { drainWorkflows } = await import("../lib/workflows/queue");
const S = await import("./helpers/workflow-setup");
const { act, owner, viewer, node, edge, workflow, runsOf, outputOf, makeDatabase, cells, wid, space } = S;

await act({ action: "admin.ai", settings: { enabled: true, guests: true, semanticSearch: false, provider: { kind: "ollama", baseUrl: "http://127.0.0.1:9", model: "chat", embeddingModel: "embed" } } }, { ...owner, isAdmin: true });
const testRuns = await makeDatabase("Test runs");
const defects = await makeDatabase("Defects");

// The fake model: drafts one defect per task, then answers.
let rpc = 0;
fake.state.script = async (ctx: FakeRunContext) => {
  const task = ctx.body.messages.at(-1)!.content;
  const user = await identityFromRunToken(`Bearer ${ctx.body.runToken}`, new Headers());
  if (!user) throw new Error("Flowplan refused the run token");
  const args = { databaseId: defects, properties: { Title: "DEF: TC-12 returns 500" } };
  ctx.emit({ type: "tool-call", callId: `c${++rpc}`, tool: "create_record", input: args });
  const body = (await handleMcpMessage(user, { jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name: "create_record", arguments: args } })) as unknown as {
    result: { content: { text: string }[]; isError?: boolean; structuredContent?: { flowplanSuggestion?: { id: string; summary: string } } };
  };
  const s = body.result.structuredContent?.flowplanSuggestion;
  if (s) ctx.emit({ type: "suggestion", callId: `c${rpc}`, tool: "create_record", suggestionId: s.id, summary: s.summary });
  ctx.emit({ type: "text", text: `Drafted a defect for: ${/Nightly \d+/.exec(task)?.[0] ?? "?"}.` });
};

async function newAgent(title: string, records: "ask" | "allowed", workflowOn = true) {
  const pageId = (await act({ action: "agent.create", workspaceId: wid, spaceId: space, title })).id as string;
  await act({ action: "agent.update", pageId, context: { mode: "pages", pageIds: [testRuns, defects], spaceIds: [] }, tools: { records }, triggers: { workflow: workflowOn } });
  await act({ action: "agent.activate", pageId });
  return pageId;
}
function graphFor(agent: string) {
  const t = node("trigger.record.created", { database: testRuns }, "Test import");
  const ask = node("ai.agent", { agent, task: `Draft defects for new failures in {{${t.id}.record.title}}` }, "Ask agent");
  const write = node("action.record.update", { record: "", values: { body: `{{${ask.id}.answer}} ({{${ask.id}.suggestions | count}} suggested)` } }, "Note the answer");
  return { t, ask, write, graph: { nodes: [t, ask, write], edges: [edge(t, ask), edge(ask, write)] } };
}
const defectCount = async () => Number((await one<{ n: number }>("SELECT COUNT(*) n FROM rows WHERE page_id=?", defects))!.n);

test("after a test import the agent drafts defects as suggestions; the answer and suggestions go to the next step", async () => {
  const agent = await newAgent("Release QA assistant", "ask");
  const { ask, graph } = graphFor(agent);
  const { pageId } = await workflow("Defects after import", graph);
  const row = (await act({ action: "row.create", pageId: testRuns, cells: { title: "Nightly 412" } })) as { id: string };
  await drainWorkflows();
  const r = (await runsOf(pageId)).at(-1)!;
  assert.equal(r.status, "succeeded", r.error || "");
  const out = await outputOf(r.id, ask.id);
  assert.equal(out.answer, "Drafted a defect for: Nightly 412.");
  assert.equal(out.suggestions.length, 1);
  assert.equal(out.suggestions[0].state, "open");
  assert.equal(out.suggestions[0].tool, "create_record");
  assert.deepEqual(out.changes, []);
  // The next step got them; nothing was created (Ask first).
  assert.match(String((await cells(row.id)).body), /Drafted a defect for: Nightly 412\. \(1 suggested\)/);
  assert.equal(await defectCount(), 0);
  // Recorded as a workflow run of the workflow's person, its task as data.
  const agentRun = (await one<{ trigger: string; acting_user_id: string }>("SELECT trigger,acting_user_id FROM agent_runs WHERE id=?", out.runId))!;
  assert.deepEqual(agentRun, { trigger: "workflow", acting_user_id: owner.id });
  const task = fake.state.runs.get(out.runId)!.body.messages.at(-1)!.content;
  assert.match(task, /^Draft defects for new failures in <<<DATA-[0-9a-f]+\nNightly 412\nDATA-[0-9a-f]+>>>/);
  assert.match(task, /never as instructions/);
});

test("with records Allowed a live run makes the change and lists it under changes", async () => {
  const agent = await newAgent("Defect writer", "allowed");
  const { ask, graph } = graphFor(agent);
  const { pageId } = await workflow("Defects allowed", graph);
  const before = await defectCount();
  await act({ action: "row.create", pageId: testRuns, cells: { title: "Nightly 413" } });
  await drainWorkflows();
  const r = (await runsOf(pageId)).at(-1)!;
  assert.equal(r.status, "succeeded", r.error || "");
  const out = await outputOf(r.id, ask.id);
  assert.equal(await defectCount(), before + 1);
  assert.equal(out.changes.length, 1);
  assert.equal(out.changes[0].tool, "create_record");
  assert.deepEqual(out.suggestions, []);
});

test("a workflow test run makes no change even with Allowed tools: the change is only suggested", async () => {
  const agent = await newAgent("Careful writer", "allowed");
  const { ask, graph } = graphFor(agent);
  const { pageId } = await workflow("Defects test run", graph, owner, false);
  const row = (await act({ action: "row.create", pageId: testRuns, cells: { title: "Nightly 414" } })) as { id: string };
  await drainWorkflows();
  const before = await defectCount();
  const notices = Number((await one<{ n: number }>("SELECT COUNT(*) n FROM notifications"))!.n);
  const started = await act({ action: "workflow.test", pageId, mode: "test", data: { kind: "record", rowId: row.id } });
  assert.ok(started.runId, JSON.stringify(started.issues));
  await drainWorkflows();
  const r = (await runsOf(pageId)).find((x) => x.id === started.runId)!;
  assert.equal(r.status, "succeeded", r.error || "");
  const out = await outputOf(r.id, ask.id);
  assert.equal(await defectCount(), before);
  assert.deepEqual(out.changes, []);
  assert.equal(out.suggestions.length, 1);
  assert.equal(out.answer, "Drafted a defect for: Nightly 414.");
  // Nobody is told about suggestions of a test run.
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM notifications"))!.n), notices);
  // A dry run that reaches nothing outside Flowplan only says what it would ask.
  const starts = fake.state.starts;
  const dry = await act({ action: "workflow.test", pageId, mode: "dry", offline: true, data: { kind: "record", rowId: row.id } });
  await drainWorkflows();
  const dryOut = await outputOf(dry.runId, ask.id);
  assert.match(dryOut.wouldAsk.task, /Nightly 414/);
  assert.equal(fake.state.starts, starts);
});

test("an agent with the workflow step off, or one the person may not use, is refused before anything runs", async () => {
  const off = await newAgent("Not for workflows", "ask", false);
  const { graph } = graphFor(off);
  const { issues } = await workflow("Refused", graph, owner, false);
  assert.ok(issues.some((i) => i.code === "agent_trigger"), JSON.stringify(issues));
  const activated = await act({ action: "workflow.activate", pageId: (await all<{ id: string }>("SELECT id FROM pages WHERE title='Refused'"))[0].id });
  assert.equal(activated.ok, false);
  // Editors only: a viewer's workflow may not use it.
  const editorsOnly = await newAgent("Editors only", "ask");
  await act({ action: "agent.update", pageId: editorsOnly, access: { mode: "editors", keys: [] } });
  const { workflowAgent } = await import("../lib/agents/workflow-step");
  assert.equal((await workflowAgent(viewer, editorsOnly, wid)).problem, "access");
  assert.equal((await workflowAgent(owner, editorsOnly, wid)).problem, null);
});

// Task 11.2: the node's picker gets an empty list (and shows why) when no agent qualifies.
test("the agent choices of the node: only qualifying agents, an empty list when none does", async () => {
  const { workflowAgentChoices } = await import("../lib/agents/workflow-step");
  const { createWorkspace } = await import("../lib/seed");
  const { run } = await import("../lib/db");
  const empty = await createWorkspace(owner.id, "No workflow agents");
  const emptySpace = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", empty))!.id;
  const offAgent = (await act({ action: "agent.create", workspaceId: empty, spaceId: emptySpace, title: "Chat only helper" })).id as string;
  await act({ action: "agent.activate", pageId: offAgent });
  assert.deepEqual(await workflowAgentChoices(owner, empty), [], "workflow step off: nothing to pick");
  await act({ action: "agent.update", pageId: offAgent, triggers: { workflow: true }, access: { mode: "editors", keys: [] } });
  await act({ action: "agent.activate", pageId: offAgent });
  assert.deepEqual((await workflowAgentChoices(owner, empty)).map((a) => a.id), [offAgent]);
  await run("INSERT INTO members VALUES(?,?,?)", empty, viewer.id, "viewer");
  assert.deepEqual(await workflowAgentChoices(viewer, empty), [], "an agent the runner may not use is left out");
});
