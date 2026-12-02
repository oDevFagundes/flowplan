// Background agent runs and schedules (openspec add-agents tasks 8.1, 8.2)
// with a fake personal-agents (tests/helpers/fake-agents-runtime.ts): the
// step kind agent.run on the workflow queue (lib/agents/jobs.ts) runs as
// the owner, leaves Ask-first changes waiting and notifies the editors, and
// a worker that lost its lease resumes the same run with Last-Event-ID; the
// schedule trigger (lib/workflows/schedules.ts) queues the latest slot once,
// never a slot twice, and pauses the agent when its owner lost access.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeRuntime, defaultScript, type FakeRunContext, type FakeScript } from "./helpers/fake-agents-runtime";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-jobs-"));
process.env.APP_URL = "https://flowplan.example.test";
process.env.FLOWPLAN_AI_REQUESTS_PER_HOUR = "100000";
delete process.env.FLOWPLAN_AI;
const fake = await startFakeRuntime();
process.env.AGENTS_URL = fake.url;
process.env.AGENTS_SERVICE_TOKEN = fake.token;
after(() => fake.close());

const { run, one, all, id } = await import("../lib/db");
const { createWorkspace, createPage } = await import("../lib/seed");
const { identityFromToken } = await import("../lib/auth");
const { command } = await import("../lib/api");
const { handleMcpMessage } = await import("../lib/mcp");
const { identityFromRunToken } = await import("../lib/agents/run-tokens");
const { enqueueAgentRun, claimAgentJobs, executeAgentJob, sweepAgentJobs } = await import("../lib/agents/jobs");
const { drainWorkflows } = await import("../lib/workflows/queue");
const { processAgentSchedules } = await import("../lib/workflows/schedules");
const { agentRunDetail } = await import("../lib/agents/views");
const { latestCronSlot, parseCron } = await import("../lib/automation-schedule");
const { scheduleCron, scheduleParts, describeSchedule } = await import("../lib/agents/schedule");
import type { Identity } from "../lib/types";

async function person(name: string, groups: string[] = []): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, JSON.stringify(groups), Date.now() + 3600_000);
  return (await identityFromToken(token))!;
}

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
await run("UPDATE documents SET html=? WHERE page_id=?", "<p>Last night: 2 cases failed.</p>", plan);
const defects = await createPage(wid, space, marta.id, "Defects", "database");
const notes = await createPage(wid, space, marta.id, "Release 1.6 notes");
const fields = JSON.parse((await one<{ fields: string }>("SELECT fields FROM databases WHERE page_id=?", defects))!.fields) as { id: string; name: string }[];

// Each test's agent is the only active one: the schedules' tick looks at all.
async function newAgent(title: string, owner: Identity, tools: Record<string, string>, schedule: { cron: string; tz: string; task: string } | null = null) {
  await run("UPDATE agents SET status='draft' WHERE status='active'");
  const pageId = ((await command(owner, { action: "agent.create", workspaceId: wid, spaceId: space, title })) as { id: string }).id;
  await command(owner, { action: "agent.update", pageId, context: { mode: "pages", pageIds: [plan, defects, notes] }, tools, ...(schedule ? { triggers: { schedule } } : {}) });
  await command(owner, { action: "agent.activate", pageId });
  return pageId;
}

// ---- the fake runtime's side: Flowplan's MCP endpoint with the run token ----
let rpcSeq = 0;
async function callTool(ctx: FakeRunContext, name: string, args: Record<string, unknown>) {
  const callId = `c${++rpcSeq}`;
  ctx.emit({ type: "tool-call", callId, tool: name, input: args });
  const user = await identityFromRunToken(`Bearer ${ctx.body.runToken}`, new Headers());
  if (!user) throw new Error("Flowplan refused the run token");
  const body = (await handleMcpMessage(user, { jsonrpc: "2.0", id: ++rpcSeq, method: "tools/call", params: { name, arguments: args } })) as unknown as {
    result?: { content: { text: string }[]; isError?: boolean; structuredContent?: { flowplanSuggestion?: { id: string; summary: string } } };
  };
  const result = body.result!;
  const text = result.content.map((c) => c.text).join("\n");
  ctx.emit(result.isError ? { type: "tool-error", callId, tool: name, error: text } : { type: "tool-result", callId, tool: name, preview: text.slice(0, 2000) });
  const s = result.structuredContent?.flowplanSuggestion;
  if (s) ctx.emit({ type: "suggestion", callId, tool: name, suggestionId: s.id, summary: s.summary });
  return { text, error: !!result.isError, suggestion: s };
}
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
async function until(check: () => Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const notificationsOf = async (userId: string, pageId: string) => await all<{ body: string; kind: string }>("SELECT body,kind FROM notifications WHERE user_id=? AND page_id=?", userId, pageId);

// ---------------------------------------------------------------- 8.1

// A queued run of the schedule trigger acts as the owner; the slot itself
// is far away (1 January), the tests queue the runs themselves.
const YEARLY = { cron: "0 8 1 1 *", tz: "Europe/Berlin", task: "Yearly report" };

test("a queued agent run acts as the owner, leaves Ask-first changes waiting and notifies the editors", async () => {
  const agent = await newAgent("Defect drafter", marta, { records: "ask", pages: "ask", comments: "off" }, YEARLY);
  const rowsBefore = Number((await one<{ n: number }>("SELECT COUNT(*) n FROM rows WHERE page_id=?", defects))!.n);
  let actingAs = "";
  fake.state.script = async (ctx) => {
    actingAs = (await identityFromRunToken(`Bearer ${ctx.body.runToken}`, new Headers()))!.id;
    assert.equal(ctx.body.context.trigger, "schedule");
    assert.equal(ctx.body.messages.at(-1)!.content, "Draft defects for last night's failures");
    const s = await callTool(ctx, "create_record", { databaseId: defects, properties: { [fields[0].name]: "Login fails" } });
    assert.equal(s.error, false, s.text);
    assert.ok(s.suggestion, "Ask first gives a suggestion");
    ctx.emit({ type: "text", text: "I suggested one defect." });
    ctx.usage.inputTokens += 50;
    ctx.usage.outputTokens += 10;
  };
  const job = (await enqueueAgentRun({ pageId: agent, trigger: "schedule", actingUserId: marta.id, task: "Draft defects for last night's failures" }))!;
  await drainWorkflows();
  fake.state.script = defaultScript;
  assert.equal(actingAs, marta.id, "the run token acts as the owner");
  const r = (await one<{ trigger: string; acting_user_id: string; status: string; tokens_in: number; conversation_id: string }>("SELECT trigger,acting_user_id,status,tokens_in,conversation_id FROM agent_runs WHERE id=?", job.runId))!;
  assert.deepEqual([r.trigger, r.acting_user_id, r.status, Number(r.tokens_in)], ["schedule", marta.id, "done", 50]);
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM rows WHERE page_id=?", defects))!.n), rowsBefore, "no Ask-first change is made");
  assert.equal((await one<{ state: string }>("SELECT state FROM agent_suggestions WHERE run_id=?", job.runId))!.state, "open");
  assert.equal((await one<{ status: string }>("SELECT status FROM agent_jobs WHERE id=?", job.jobId))!.status, "done");
  // The run token ends at done.
  assert.ok(!(await one("SELECT 1 FROM agent_run_tokens WHERE run_id=? AND revoked_at IS NULL", job.runId)));
  // Editors (owner Marta and Ben) are told, the viewer is not.
  for (const who of [marta, ben]) {
    const n = await notificationsOf(who.id, agent);
    assert.equal(n.length, 1, who.name);
    assert.match(n[0].body, /Vorschlag wartet|suggestion is waiting/);
  }
  assert.equal((await notificationsOf(cleo.id, agent)).length, 0);
  // An editor decides the suggestion of an unattended run.
  const suggestion = (await one<{ id: string }>("SELECT id FROM agent_suggestions WHERE run_id=?", job.runId))!;
  await command(ben, { action: "agent.suggestion.apply", suggestionId: suggestion.id });
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM rows WHERE page_id=?", defects))!.n), rowsBefore + 1);
  // The answer is stored with the task, so Activity shows both.
  const detail = (await agentRunDetail(marta, agent, job.runId)) as { request?: string | null; answer?: string | null };
  assert.equal(detail.answer, "I suggested one defect.");
  // The same dedupe key queues nothing more.
  assert.ok(await enqueueAgentRun({ pageId: agent, trigger: "schedule", actingUserId: marta.id, task: "x", dedupeKey: "k1" }));
  assert.equal(await enqueueAgentRun({ pageId: agent, trigger: "schedule", actingUserId: marta.id, task: "x", dedupeKey: "k1" }), null);
  await run("DELETE FROM agent_jobs WHERE dedupe_key='k1'");
});

// The first worker follows the run until the middle, then loses its lease;
// the second one takes the job up and resumes the same run.
async function lostLease(agent: string, beforeStartedSaved: boolean) {
  const gate = deferred();
  fake.state.script = async (ctx) => {
    ctx.emit({ type: "text", text: "First half. " });
    await gate.promise;
    ctx.emit({ type: "text", text: "Second half." });
    ctx.usage.inputTokens += 20;
  };
  const startsBefore = fake.state.starts;
  const requestsBefore = fake.state.requests.length;
  const job = (await enqueueAgentRun({ pageId: agent, trigger: "schedule", actingUserId: marta.id, task: "Summarize" }))!;
  const [claimed] = await claimAgentJobs(1);
  assert.equal(claimed.id, job.jobId);
  const first = executeAgentJob(claimed);
  // The first half is stored with the job.
  await until(async () => ((await one<{ last_event: number }>("SELECT last_event FROM agent_jobs WHERE id=?", job.jobId))?.last_event ?? 0) >= 2);
  // The lease runs out (a hung instance) and the sweeper queues the job again.
  await run("UPDATE agent_jobs SET lease_until=? WHERE id=?", Date.now() - 1000, job.jobId);
  if (beforeStartedSaved) await run("UPDATE agent_jobs SET started=0 WHERE id=?", job.jobId);
  assert.equal(await sweepAgentJobs(), 1);
  await run("UPDATE agent_jobs SET due_at=0 WHERE id=?", job.jobId);
  const [again] = await claimAgentJobs(1);
  assert.equal(again.id, job.jobId);
  const second = executeAgentJob(again);
  gate.resolve();
  await Promise.all([first, second]);
  fake.state.script = defaultScript;
  const requests = fake.state.requests.slice(requestsBefore);
  assert.equal(fake.state.starts - startsBefore, 1, "personal-agents started one run");
  assert.equal(requests.filter((q) => q.method === "POST" && q.path === "/runs").length, beforeStartedSaved ? 2 : 1, "a retried start uses the same run id");
  const resumed = requests.filter((q) => q.path.endsWith("/events") && q.lastEventId);
  assert.ok(resumed.length >= 1 && Number(resumed[0].lastEventId) >= 2, "the second worker resumes with Last-Event-ID");
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM agent_runs WHERE id=?", job.runId))!.n), 1);
  const r = (await one<{ status: string; conversation_id: string }>("SELECT status,conversation_id FROM agent_runs WHERE id=?", job.runId))!;
  assert.equal(r.status, "done");
  const answers = await all<{ content: string }>("SELECT content FROM agent_messages WHERE run_id=? AND role='assistant'", job.runId);
  assert.deepEqual(
    answers.map((a) => a.content),
    ["First half. Second half."],
    "one answer with both halves",
  );
  assert.equal((await one<{ status: string }>("SELECT status FROM agent_jobs WHERE id=?", job.jobId))!.status, "done");
}

test("a lost lease resumes with Last-Event-ID without a second run", async () => {
  const agent = await newAgent("Resumer", marta, { records: "ask" }, YEARLY);
  await lostLease(agent, false);
  // Lost before the start was noted: the start is sent again with the same
  // run id, personal-agents answers 200 for the run it knows.
  await lostLease(agent, true);
});

test("personal-agents unreachable: the job is tried again later, nothing is recorded as done", async () => {
  const agent = await newAgent("Retrier", marta, { records: "ask" }, YEARLY);
  const url = process.env.AGENTS_URL;
  process.env.AGENTS_URL = "http://127.0.0.1:9";
  try {
    const job = (await enqueueAgentRun({ pageId: agent, trigger: "schedule", actingUserId: marta.id, task: "Hi" }))!;
    await drainWorkflows();
    const row = (await one<{ status: string; attempt: number; due_at: number }>("SELECT status,attempt,due_at FROM agent_jobs WHERE id=?", job.jobId))!;
    assert.equal(row.status, "queued");
    assert.equal(Number(row.attempt), 1);
    assert.ok(Number(row.due_at) > Date.now());
    process.env.AGENTS_URL = url;
    await drainWorkflows({ now: () => Date.now() + 3_600_000 });
    assert.equal((await one<{ status: string }>("SELECT status FROM agent_runs WHERE id=?", job.runId))!.status, "done");
  } finally {
    process.env.AGENTS_URL = url;
  }
});

// ---------------------------------------------------------------- 8.2

test("cron slots: presets, the latest time since, weekends and invalid expressions", () => {
  assert.equal(scheduleCron({ kind: "weekdays", time: "08:00", weekday: 1, cron: "" }), "0 8 * * 1-5");
  assert.equal(scheduleCron({ kind: "weekly", time: "17:30", weekday: 5, cron: "" }), "30 17 * * 5");
  assert.equal(scheduleCron({ kind: "daily", time: "07:05", weekday: 1, cron: "" }), "5 7 * * *");
  assert.deepEqual(scheduleParts("0 8 * * 1-5"), { kind: "weekdays", time: "08:00", weekday: 1, cron: "0 8 * * 1-5" });
  assert.equal(scheduleParts("*/15 9-17 * * *").kind, "cron");
  assert.equal(describeSchedule({ cron: "0 8 * * 1-5", tz: "Europe/Berlin" }, (_de, en) => en), "Weekdays at 08:00 (Europe/Berlin)");
  for (const bad of ["", "0 8 * *", "60 8 * * *", "0 24 * * *", "0 8 * * 8", "a b c d e"]) assert.equal(parseCron(bad), null, bad);
  assert.ok(parseCron("0 8 * * MON-FRI"));
  const since = Date.parse("2026-11-01T00:00:00Z");
  // Monday 07:00 in Berlin: the latest weekday slot is Friday 08:00.
  const monday = latestCronSlot("0 8 * * 1-5", "Europe/Berlin", since, Date.parse("2026-11-30T06:00:00Z"))!;
  assert.equal(monday.key, "2026-11-27T08:00");
  assert.equal(monday.at, Date.parse("2026-11-27T07:00:00Z"));
  // Not before `since`.
  assert.equal(latestCronSlot("0 8 * * *", "Europe/Berlin", Date.parse("2026-12-02T09:00:00Z"), Date.parse("2026-12-02T10:00:00Z")), null);
  // Day of month or day of week, as in cron.
  assert.equal(latestCronSlot("0 9 1 * 1", "UTC", since, Date.parse("2026-11-30T10:00:00Z"))!.key, "2026-11-30T09:00");
  assert.equal(latestCronSlot("0 8 * * *", "Not/AZone", since, Date.now()), null);
});

test("agent.update refuses an invalid schedule", async () => {
  const agent = await newAgent("Bad schedule", marta, {});
  await assert.rejects(command(marta, { action: "agent.update", pageId: agent, triggers: { schedule: { cron: "every morning", tz: "Europe/Berlin", task: "x" } } }), (e: { status?: number }) => e.status === 400);
  await assert.rejects(command(marta, { action: "agent.update", pageId: agent, triggers: { schedule: { cron: "0 8 * * *", tz: "Mars/Olympus", task: "x" } } }), (e: { status?: number }) => e.status === 400);
  await assert.rejects(command(marta, { action: "agent.update", pageId: agent, triggers: { schedule: { cron: "0 8 * * *", tz: "UTC", task: "  " } } }), (e: { status?: number }) => e.status === 400);
});

const WEEKDAYS_8 = { cron: "0 8 * * 1-5", tz: "Europe/Berlin" };
const at = (iso: string) => Date.parse(iso);
async function savedAt(agent: string, iso: string) {
  await run("UPDATE agents SET updated_at=? WHERE page_id=?", at(iso), agent);
}
const jobsOf = async (agent: string) => await all<{ id: string; run_id: string; acting_user_id: string; task: string; dedupe_key: string }>("SELECT id,run_id,acting_user_id,task,dedupe_key FROM agent_jobs WHERE page_id=? ORDER BY created_at", agent);

test("the morning summary: weekdays at 08:00 appends to the notes as the owner", async () => {
  const task = "Summarize last night's run in Release 1.6 notes";
  const agent = await newAgent("Morning summary", marta, { pages: "allowed" }, { ...WEEKDAYS_8, task });
  // Saved on Wednesday at 07:00 in Berlin (06:00 UTC).
  await savedAt(agent, "2026-12-02T06:00:00Z");
  assert.equal(await processAgentSchedules(at("2026-12-02T06:55:00Z")), 0, "before 08:00 nothing is due");
  fake.state.script = async (ctx) => {
    assert.equal(ctx.body.messages.at(-1)!.content, task);
    const r = await callTool(ctx, "append_to_page", { pageId: notes, markdown: "Nightly run: 2 cases failed." });
    assert.equal(r.error, false, r.text);
    ctx.emit({ type: "text", text: "Summary added to Release 1.6 notes." });
  };
  assert.equal(await processAgentSchedules(at("2026-12-02T07:05:00Z")), 1);
  const [job] = await jobsOf(agent);
  assert.equal(job.acting_user_id, marta.id);
  assert.equal(job.task, task);
  assert.equal(job.dedupe_key, `agent:${agent}:schedule:2026-12-02T08:00`);
  await drainWorkflows();
  fake.state.script = defaultScript;
  const r = (await one<{ trigger: string; acting_user_id: string; status: string }>("SELECT trigger,acting_user_id,status FROM agent_runs WHERE id=?", job.run_id))!;
  assert.deepEqual([r.trigger, r.acting_user_id, r.status], ["schedule", marta.id, "done"]);
  const html = (await one<{ html: string }>("SELECT html FROM documents WHERE page_id=?", notes))!.html;
  assert.match(html, /Nightly run: 2 cases failed\./);
  const step = (await one<{ tool: string; mode: string; outcome: string }>("SELECT tool,mode,outcome FROM agent_steps WHERE run_id=? AND tool='append_to_page'", job.run_id))!;
  assert.deepEqual([step.mode, step.outcome], ["allowed", "applied"]);
  const detail = (await agentRunDetail(marta, agent, job.run_id)) as { answer?: string | null };
  assert.equal(detail.answer, "Summary added to Release 1.6 notes.");
});

test("two missed days run once, for the latest slot; a slot never runs twice", async () => {
  const agent = await newAgent("Missed days", marta, {}, { ...WEEKDAYS_8, task: "Report" });
  // Saved on Monday; the instance was down from Monday evening until
  // Wednesday 10:00 in Berlin: Tuesday's and Wednesday's 08:00 were missed.
  await savedAt(agent, "2026-11-30T18:00:00Z");
  assert.equal(await processAgentSchedules(at("2026-12-02T09:00:00Z")), 1);
  let jobs = await jobsOf(agent);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].dedupe_key, `agent:${agent}:schedule:2026-12-02T08:00`);
  // Every later tick of the same slot, and two at once, queue nothing.
  assert.equal(await processAgentSchedules(at("2026-12-02T09:01:00Z")), 0);
  assert.deepEqual(await Promise.all([processAgentSchedules(at("2026-12-02T12:00:00Z")), processAgentSchedules(at("2026-12-02T12:00:00Z"))]), [0, 0]);
  await drainWorkflows();
  assert.equal(await processAgentSchedules(at("2026-12-02T15:00:00Z")), 0, "not after it ran either");
  // Thursday's slot is a new one.
  assert.equal(await processAgentSchedules(at("2026-12-03T07:01:00Z")), 1);
  jobs = await jobsOf(agent);
  assert.deepEqual(
    jobs.map((j) => j.dedupe_key.slice(-16)),
    ["2026-12-02T08:00", "2026-12-03T08:00"],
  );
  await drainWorkflows();
});

test("a schedule saved after today's time first runs the next day", async () => {
  const agent = await newAgent("Saved late", marta, {}, { cron: "0 8 * * *", tz: "Europe/Berlin", task: "Report" });
  await savedAt(agent, "2026-12-02T09:00:00Z"); // 10:00 in Berlin
  assert.equal(await processAgentSchedules(at("2026-12-02T09:01:00Z")), 0);
  assert.equal(await processAgentSchedules(at("2026-12-02T20:00:00Z")), 0);
  assert.equal(await processAgentSchedules(at("2026-12-03T07:00:00Z")), 1);
  await drainWorkflows();
});

test("the owner lost access: the run does not start, the agent is paused and the space's owners are told", async () => {
  // Ben (an editor) owns the agent; then he becomes a viewer.
  const agent = await newAgent("Ben's summary", ben, { pages: "allowed" }, { ...WEEKDAYS_8, task: "Report" });
  await savedAt(agent, "2026-11-30T18:00:00Z");
  await run("UPDATE members SET role='viewer' WHERE workspace_id=? AND user_id=?", wid, ben.id);
  const starts = fake.state.starts;
  const runs = Number((await one<{ n: number }>("SELECT COUNT(*) n FROM agent_runs WHERE page_id=?", agent))!.n);
  try {
    assert.equal(await processAgentSchedules(at("2026-12-02T07:05:00Z")), 0);
    await drainWorkflows();
    assert.equal(fake.state.starts, starts, "nothing reached personal-agents");
    assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM agent_runs WHERE page_id=?", agent))!.n), runs, "no run recorded");
    assert.equal((await jobsOf(agent)).length, 0);
    const a = (await one<{ status: string; version: number }>("SELECT status,version FROM agents WHERE page_id=?", agent))!;
    assert.equal(a.status, "paused");
    assert.equal((await one<{ saved_by: string | null }>("SELECT saved_by FROM agent_versions WHERE page_id=? AND version=?", agent, a.version))!.saved_by, null);
    // Marta owns the workspace and so the space: she is told; Ben and Cleo are not.
    const told = await notificationsOf(marta.id, agent);
    assert.equal(told.length, 1);
    assert.match(told[0].body, /pausiert|paused/);
    assert.equal((await notificationsOf(cleo.id, agent)).length, 0);
    // A paused agent is not paused (nor announced) again.
    assert.equal(await processAgentSchedules(at("2026-12-03T07:05:00Z")), 0);
    assert.equal((await notificationsOf(marta.id, agent)).length, 1);
    // Marta activates it again: she becomes the owner, and it runs as her.
    await command(marta, { action: "agent.activate", pageId: agent });
    assert.equal((await one<{ owner_id: string }>("SELECT owner_id FROM agents WHERE page_id=?", agent))!.owner_id, marta.id);
    await savedAt(agent, "2026-12-03T18:00:00Z");
    assert.equal(await processAgentSchedules(at("2026-12-04T07:05:00Z")), 1);
    assert.equal((await jobsOf(agent))[0].acting_user_id, marta.id);
    await drainWorkflows();
  } finally {
    await run("UPDATE members SET role='editor' WHERE workspace_id=? AND user_id=?", wid, ben.id);
  }
});

test("the owner lost access after the slot was queued: the job checks again before it starts", async () => {
  const agent = await newAgent("Checked again", ben, {}, { ...WEEKDAYS_8, task: "Report" });
  await savedAt(agent, "2026-11-30T18:00:00Z");
  assert.equal(await processAgentSchedules(at("2026-12-02T07:05:00Z")), 1);
  await run("UPDATE members SET role='viewer' WHERE workspace_id=? AND user_id=?", wid, ben.id);
  const starts = fake.state.starts;
  try {
    await drainWorkflows();
    assert.equal(fake.state.starts, starts);
    const [job] = await jobsOf(agent);
    assert.equal((await one<{ status: string }>("SELECT status FROM agent_jobs WHERE id=?", job.id))!.status, "cancelled");
    assert.ok(!(await one("SELECT 1 FROM agent_runs WHERE id=?", job.run_id)));
    assert.equal((await one<{ status: string }>("SELECT status FROM agents WHERE page_id=?", agent))!.status, "paused");
    assert.equal((await notificationsOf(marta.id, agent)).length, 1);
  } finally {
    await run("UPDATE members SET role='editor' WHERE workspace_id=? AND user_id=?", wid, ben.id);
  }
});

test("a paused agent's schedule does not run", async () => {
  const agent = await newAgent("Paused one", marta, {}, { ...WEEKDAYS_8, task: "Report" });
  await command(marta, { action: "agent.pause", pageId: agent });
  await savedAt(agent, "2026-11-30T18:00:00Z");
  assert.equal(await processAgentSchedules(at("2026-12-02T07:05:00Z")), 0);
});
