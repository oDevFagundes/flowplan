// Mentions of agents in comments (openspec add-agents tasks 9.1–9.4) with a
// fake personal-agents (tests/helpers/fake-agents-runtime.ts): "@handle" in
// page and record comments and agent mention nodes in text comments queue
// one reply per agent (lib/agents/mentions.ts), at most 3, each checked on
// its own; the reply is posted in the thread only when everything the run
// read is visible to everyone who can read the thread – otherwise only a
// note, the answer in the person's conversation and a notification – and
// checked again for each viewer (a reader added after the run sees only the
// note). Agents never start agents. An edit asks before sending again;
// mentions follow renames and show deleted agents.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeRuntime, defaultScript, type FakeRunContext } from "./helpers/fake-agents-runtime";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-mentions-"));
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
const { command, pageData } = await import("../lib/api");
const { handleMcpMessage } = await import("../lib/mcp");
const { identityFromRunToken } = await import("../lib/agents/run-tokens");
const { drainWorkflows } = await import("../lib/workflows/queue");
const { htmlState } = await import("../lib/document-server");
const { commentAnchor } = await import("../lib/comment-positions");
const { withCommentDocument, inlineThreads, inlineMentionCandidates } = await import("../lib/inline-comments");
import type { Comment, Identity } from "../lib/types";
import type { InlineThread } from "../lib/inline-comment-types";
import type { MentionOutcome } from "../lib/agents/mentions";

async function person(name: string, groups: string[] = []): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, JSON.stringify(groups), Date.now() + 3600_000);
  return (await identityFromToken(token))!;
}

const admin = await person("Ada", ["flowplan-admins"]);
const paulo = await person("Paulo"),
  jonas = await person("Jonas"),
  cleo = await person("Cleo");
await command(admin, { action: "admin.ai", settings: { enabled: true, guests: true, semanticSearch: false, provider: { kind: "ollama", baseUrl: "http://127.0.0.1:9", model: "chat", embeddingModel: "embed" } } });
const wid = await createWorkspace(paulo.id, "Release app");
await run("INSERT INTO members VALUES(?,?,?)", wid, jonas.id, "editor");
await run("INSERT INTO members VALUES(?,?,?)", wid, cleo.id, "viewer");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const plan = await createPage(wid, space, paulo.id, "Complaints test plan");
await run("UPDATE documents SET html=? WHERE page_id=?", "<p>TC-19 blocked by DEF-209.</p>", plan);
const defects = await createPage(wid, space, paulo.id, "Defects", "database");
const outside = await createPage(wid, space, paulo.id, "Marketing ideas");
const doc = await createPage(wid, space, paulo.id, "Release notes");
const docHtml = "<p>Release 1.6 ships on Friday</p>";
await run("UPDATE documents SET html=?,state=? WHERE page_id=?", docHtml, htmlState(docHtml), doc);
// A private space only Paulo can read, with a page about salaries.
const privateSpace = ((await command(paulo, { action: "space.create", workspaceId: wid, name: "Management", private: true })) as { id: string }).id;
const salaries = await createPage(wid, privateSpace, paulo.id, "Salaries");
await run("UPDATE documents SET html=? WHERE page_id=?", "<p>Jonas earns a lot.</p>", salaries);
// Two pages of the private space shared with Jonas: a thread and its source.
const board = await createPage(wid, privateSpace, paulo.id, "Board thread");
const budget = await createPage(wid, privateSpace, paulo.id, "Budget");
await run("UPDATE documents SET html=? WHERE page_id=?", "<p>Budget: 10k.</p>", budget);
for (const p of [board, budget]) await command(paulo, { action: "grant.set", resourceId: p, userId: jonas.id, role: "editor" });
const row = ((await command(paulo, { action: "row.create", pageId: defects, cells: {} })) as { id: string }).id;

const CONTEXT = [plan, defects, doc, salaries, board, budget];
async function newAgent(title: string, extra: Record<string, unknown> = {}) {
  const pageId = ((await command(paulo, { action: "agent.create", workspaceId: wid, spaceId: space, title })) as { id: string }).id;
  await command(paulo, { action: "agent.update", pageId, context: { mode: "pages", pageIds: CONTEXT }, tools: { comments: "allowed" }, triggers: { mention: true }, ...extra });
  await command(paulo, { action: "agent.activate", pageId });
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
    result?: { content: { text: string }[]; isError?: boolean };
  };
  const text = body.result!.content.map((c) => c.text).join("\n");
  ctx.emit(body.result!.isError ? { type: "tool-error", callId, tool: name, error: text } : { type: "tool-result", callId, tool: name, preview: text.slice(0, 2000) });
  return { text, error: !!body.result!.isError };
}
// The runtime reads these pages, then answers.
function answering(text: string, read: string[] = []) {
  const seen: { task: string; agent: string }[] = [];
  fake.state.script = async (ctx) => {
    seen.push({ task: ctx.body.messages.at(-1)!.content, agent: ctx.body.agent.id });
    for (const pageId of read) assert.equal((await callTool(ctx, "read_page", { pageId })).error, false);
    ctx.emit({ type: "text", text });
  };
  return seen;
}
const comment = async (who: Identity, pageId: string, body: string, rowId?: string) =>
  (await command(who, { action: "comment.create", pageId, body, ...(rowId ? { rowId } : {}) })) as { id: string; agents?: MentionOutcome[] };
const repliesOn = async (who: Identity, pageId: string, agent?: string) =>
  ((await pageData(who, pageId)) as { comments: Comment[] }).comments.filter((c) => c.agentReply && (!agent || c.agentReply.agent.pageId === agent));
const jobCount = async () => Number((await one<{ n: number }>("SELECT COUNT(*) n FROM agent_jobs"))!.n);

beforeEach(async () => {
  fake.state.script = defaultScript;
  await run("DELETE FROM notifications");
});

// ---------------------------------------------------------------- 9.1

test("a record comment mentioning an agent gets its reply in the thread, as the person, with the thread as data", async () => {
  const agent = await newAgent("Defect helper");
  await comment(jonas, defects, "TC-19 failed again last night.", row);
  const seen = answering("TC-19 is still blocked by DEF-209. Ask @defect-helper again tomorrow.", [plan]);
  const saved = await comment(paulo, defects, "@defect-helper is DEF-209 still blocking TC-19?", row);
  assert.deepEqual(saved.agents?.map((a) => [a.handle, a.queued]), [["defect-helper", true]]);
  const jobsBefore = await jobCount();
  await drainWorkflows();
  // The task is the comment; the earlier comment is framed as data.
  assert.equal(seen.length, 1);
  assert.match(seen[0].task, /^@defect-helper is DEF-209 still blocking TC-19\?/);
  assert.match(seen[0].task, /Jonas: TC-19 failed again last night\.\n/);
  assert.match(seen[0].task, /FLOWPLAN-CONTENT-[0-9a-f]+\n/);
  const r = (await one<{ trigger: string; acting_user_id: string; status: string }>("SELECT trigger,acting_user_id,status FROM agent_runs WHERE page_id=?", agent))!;
  assert.deepEqual([r.trigger, r.acting_user_id, r.status], ["mention", paulo.id, "done"]);
  // The reply: a comment of Paulo marked as written by the agent; its body
  // carries nothing, the answer is kept apart.
  const stored = (await one<{ author_id: string; body: string; row_id: string }>("SELECT author_id,body,row_id FROM comments WHERE agent_page_id=?", agent))!;
  assert.deepEqual([stored.author_id, stored.body, stored.row_id], [paulo.id, "", row]);
  for (const who of [jonas, cleo, paulo]) {
    const [reply] = await repliesOn(who, defects);
    assert.equal(reply.agentReply!.answer, "TC-19 is still blocked by DEF-209. Ask @defect-helper again tomorrow.", who.name);
    assert.equal(reply.agentReply!.agent.name, "Defect helper");
    assert.equal(reply.agentReply!.personName, "Paulo");
    assert.equal(reply.agentReply!.private, false);
  }
  // The run's suggestions and changes go only to the person who mentioned it.
  assert.ok((await repliesOn(paulo, defects))[0].agentReply!.run);
  assert.equal((await repliesOn(jonas, defects))[0].agentReply!.run, undefined);
  // The handle in the agent's reply started nothing.
  await drainWorkflows();
  assert.equal(await jobCount(), jobsBefore);
  // Posted once: the job's end again changes nothing.
  const { postMentionReply } = await import("../lib/agents/mentions");
  const job = (await one<{ run_id: string; source: string }>("SELECT run_id,source FROM agent_jobs WHERE page_id=?", agent))!;
  assert.equal(await postMentionReply(job.run_id, JSON.parse(job.source)), null);
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM comments WHERE agent_page_id=?", agent))!.n), 1);
});

test("a page outside the agent's context, a person who may not use it and the trigger off: no run, and why", async () => {
  const agent = await newAgent("Scoped helper", { access: { mode: "selected", keys: [`user:${jonas.id}`] } });
  const before = await jobCount();
  assert.deepEqual((await comment(paulo, outside, "@scoped-helper summarize")).agents?.map((a) => [a.queued, a.reason]), [[false, "context"]]);
  // Cleo is neither an editor nor selected.
  assert.deepEqual((await comment(cleo, plan, "@scoped-helper summarize")).agents?.map((a) => [a.queued, a.reason]), [[false, "access"]]);
  await command(paulo, { action: "agent.update", pageId: agent, triggers: { mention: false } });
  assert.deepEqual((await comment(paulo, plan, "@scoped-helper summarize")).agents?.map((a) => [a.queued, a.reason]), [[false, "trigger"]]);
  assert.equal(await jobCount(), before);
  // The comments themselves are saved.
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM comments WHERE body LIKE '@scoped-helper%'"))!.n), 3);
  // The mention list offers neither the agent with the trigger off nor on a page outside.
  assert.equal((await inlineMentionCandidates(paulo, doc, undefined, "scoped")).length, 0);
});

// openspec add-comment-mention-list task 2.4: what the "@" list of page and
// record comments inserts (lib/mention-trigger.ts) is resolved by the server
// as it is – no server change: one mention notification for the picked
// person, one queued run for the picked agent.
test("the @ list's picks in a plain comment: the person gets one mention, the agent one queued run", async () => {
  const { insertTextMention, textMentionQuery } = await import("../lib/mention-trigger");
  const agent = await newAgent("Picked helper");
  const pick = async (text: string, kind: "agent" | "person", name: string) => {
    const range = textMentionQuery(text, text.length)!;
    const choice = (await inlineMentionCandidates(paulo, doc, undefined, range.query)).find((c) => (c.kind || "person") === kind && c.name === name)!;
    assert.ok(choice, `${name} is offered for "@${range.query}"`);
    return insertTextMention(text, range, kind === "agent" ? choice.handle! : choice.name).text;
  };
  let body = await pick("Can @jon", "person", "Jonas");
  body = await pick(`${body}and @pick`, "agent", "Picked helper");
  assert.equal(body, "Can @Jonas and @picked-helper ");
  const before = await jobCount();
  const saved = await comment(paulo, doc, `${body}check the notes?`);
  assert.deepEqual(saved.agents?.map((a) => [a.handle, a.queued]), [["picked-helper", true]]);
  assert.equal(await jobCount(), before + 1);
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM agent_jobs WHERE page_id=?", agent))!.n), 1);
  const notes = await all<{ user_id: string; kind: string }>("SELECT user_id,kind FROM notifications WHERE page_id=? AND user_id=?", doc, jonas.id);
  assert.deepEqual(notes.map((n) => n.kind), ["mention"]);
  await drainWorkflows();
});

test("two agents reply on their own; a fourth agent is refused because of the limit", async () => {
  const a = await newAgent("Req review"),
    b = await newAgent("Test lead"),
    c = await newAgent("Risk check"),
    d = await newAgent("Doc writer");
  const seen = answering("On it.");
  const two = await comment(paulo, plan, "@req-review @test-lead check TC-12");
  assert.deepEqual(two.agents?.map((x) => x.queued), [true, true]);
  await drainWorkflows();
  assert.deepEqual(seen.map((s) => s.agent).sort(), [a, b].sort());
  assert.equal(Number((await one<{ n: number }>("SELECT COUNT(*) n FROM comments WHERE page_id=? AND agent_page_id IN (?,?)", plan, a, b))!.n), 2);
  seen.length = 0;
  const four = await comment(paulo, plan, "@req-review @test-lead @risk-check @doc-writer all of you");
  assert.deepEqual(four.agents?.map((x) => [x.handle, x.queued, x.reason ?? null]), [
    ["req-review", true, null],
    ["test-lead", true, null],
    ["risk-check", true, null],
    ["doc-writer", false, "max"],
  ]);
  await drainWorkflows();
  assert.deepEqual(seen.map((s) => s.agent).sort(), [a, b, c].sort());
  assert.ok(!(await one("SELECT 1 FROM agent_jobs WHERE page_id=?", d)));
});

test("a comment an agent writes with its own tool never starts an agent, even with a handle", async () => {
  await newAgent("Commenter");
  const target = await newAgent("Target agent");
  fake.state.script = async (ctx) => {
    assert.equal((await callTool(ctx, "add_comment", { pageId: plan, markdown: "@target-agent please take over" })).error, false);
    ctx.emit({ type: "text", text: "Done." });
  };
  await comment(paulo, plan, "@commenter leave a note");
  await drainWorkflows();
  assert.ok(await one("SELECT 1 FROM comments WHERE body LIKE '@target-agent please%'"), "the agent's comment is there");
  assert.ok(!(await one("SELECT 1 FROM agent_jobs WHERE page_id=?", target)), "and started nothing");
});

test("an applied Ask-first comment of an agent with a handle starts no agent either", async () => {
  const drafter = await newAgent("Drafter", { tools: { comments: "ask" } });
  const target = await newAgent("Second agent");
  fake.state.script = async (ctx) => {
    assert.equal((await callTool(ctx, "add_comment", { pageId: plan, markdown: "@second-agent please check" })).error, false);
    ctx.emit({ type: "text", text: "Suggested a comment." });
  };
  await comment(paulo, plan, "@drafter suggest a note");
  await drainWorkflows();
  const runId = (await one<{ id: string }>("SELECT id FROM agent_runs WHERE page_id=?", drafter))!.id;
  const suggestion = (await one<{ id: string }>("SELECT id FROM agent_suggestions WHERE run_id=?", runId))!.id;
  await command(paulo, { action: "agent.suggestion.apply", suggestionId: suggestion });
  assert.ok(await one("SELECT 1 FROM comments WHERE body LIKE '@second-agent please%'"));
  await drainWorkflows();
  assert.ok(!(await one("SELECT 1 FROM agent_jobs WHERE page_id=?", target)));
});

// ---------------------------------------------------------------- 9.2

test("a run that read something a thread reader may not see answers privately: only a note, the conversation, a notification", async () => {
  const agent = await newAgent("Pay helper");
  answering("Jonas earns a lot.", [salaries]);
  await comment(paulo, plan, "@pay-helper what does Jonas earn?");
  await drainWorkflows();
  const reply = (await one<{ private: number; answer: string; item_id: string }>("SELECT private,answer,item_id FROM agent_replies WHERE agent_page_id=?", agent))!;
  assert.equal(reply.private, 1);
  // Nobody sees the answer in the thread – the note only, also Paulo.
  for (const who of [jonas, cleo, paulo]) {
    const [shown] = await repliesOn(who, plan, agent);
    assert.equal(shown.agentReply!.answer, null, who.name);
    assert.equal(shown.agentReply!.private, true);
    assert.equal(shown.body, "");
  }
  // Paulo has the answer in his conversation with the agent, and a link to it.
  const mine = (await repliesOn(paulo, plan, agent))[0].agentReply!;
  assert.equal(mine.mine, true);
  assert.ok(mine.conversationId);
  assert.equal((await one<{ content: string }>("SELECT content FROM agent_messages WHERE conversation_id=? AND role='assistant'", mine.conversationId))!.content, "Jonas earns a lot.");
  assert.equal((await repliesOn(jonas, plan, agent))[0].agentReply!.conversationId, null);
  // Paulo is notified, without the answer; nobody else.
  const notes = await all<{ user_id: string; body: string }>("SELECT user_id,body FROM notifications WHERE page_id=?", agent);
  assert.deepEqual(notes.map((n) => n.user_id), [paulo.id]);
  assert.match(notes[0].body, /privat geantwortet|answered you privately/);
  assert.doesNotMatch(notes[0].body, /earns/);
  // The answer reaches no other notification, nor the comment's text.
  assert.ok(!(await one("SELECT 1 FROM notifications WHERE body LIKE '%earns%'")));
  assert.ok(!(await one("SELECT 1 FROM comments WHERE body LIKE '%earns%'")));
});

test("a run that read only what every reader of the thread may read replies in the thread; a reader added later sees only the note", async () => {
  const agent = await newAgent("Budget helper");
  answering("The budget is 10k.", [budget]);
  // The board thread: Paulo and Jonas can read it and the budget.
  await comment(paulo, board, "@budget-helper what is the budget?");
  await drainWorkflows();
  assert.equal((await one<{ private: number }>("SELECT private FROM agent_replies WHERE agent_page_id=?", agent))!.private, 0);
  assert.equal((await repliesOn(jonas, board))[0].agentReply!.answer, "The budget is 10k.");
  // Cleo gets the board thread later, but not the budget: the note only.
  await command(paulo, { action: "grant.set", resourceId: board, userId: cleo.id, role: "viewer" });
  const [late] = await repliesOn(cleo, board);
  assert.equal(late.agentReply!.answer, null);
  assert.equal(late.body, "");
  assert.equal((await repliesOn(jonas, board))[0].agentReply!.answer, "The budget is 10k.");
  // A second mention reads nothing itself, but its task quoted the earlier
  // reply about the budget: what that read counts too – private now.
  const seen = answering("As I said, 10k.");
  await comment(paulo, board, "@budget-helper say it again");
  await drainWorkflows();
  assert.match(seen[0].task, /The budget is 10k\./, "the earlier reply is in the thread context");
  const again = (await all<{ private: number; sources: string }>("SELECT private,sources FROM agent_replies WHERE agent_page_id=? ORDER BY created_at", agent)).at(-1)!;
  assert.equal(again.private, 1);
  assert.ok(JSON.parse(again.sources).pages.includes(budget));
  const cleoSees = (await repliesOn(cleo, board, agent)).map((c) => c.agentReply!.answer);
  assert.deepEqual(cleoSees, [null, null]);
  // A thread Cleo could already read when the run read the budget: private.
  await run("DELETE FROM agent_replies");
  answering("The budget is 10k.", [budget]);
  await comment(paulo, board, "@budget-helper and now?");
  await drainWorkflows();
  assert.equal((await one<{ private: number }>("SELECT private FROM agent_replies WHERE agent_page_id=?", agent))!.private, 1);
});

test("a tool result without a page and a loaded skill not every reader may use count as unseen", async () => {
  const { runSources, sourceChecker } = await import("../lib/agents/mentions");
  const runId = id();
  await run("INSERT INTO agent_runs(id,page_id,trigger,acting_user_id,status,started_at) VALUES(?,?,'mention',?,'done',?)", runId, plan, paulo.id, Date.now());
  const step = async (n: number, tool: string, input: unknown, returned: unknown) =>
    await run("INSERT INTO agent_steps(run_id,n,tool,input,result,mode,outcome,returned,created_at) VALUES(?,?,?,?,'','read','ok',?,?)", runId, n, tool, JSON.stringify(input), JSON.stringify(returned), Date.now());
  await step(1, "read_page", { pageId: plan }, { pages: [plan], rows: [] });
  const visible = sourceChecker();
  assert.equal(await visible(cleo.id, await runSources(runId, plan)), true);
  await step(2, "load_skill", { name: "secret-skill" }, {});
  assert.equal(await visible(cleo.id, await runSources(runId, plan)), false, "a skill Cleo may not use");
  await run("DELETE FROM agent_steps WHERE run_id=? AND n=2", runId);
  await step(2, "my_tasks", {}, { pages: [], rows: [] });
  assert.equal((await runSources(runId, plan)).untied, true);
  assert.equal(await sourceChecker()(paulo.id, await runSources(runId, plan)), false);
});

// ---------------------------------------------------------------- text comments, 9.3, 9.4

const anchor = await withCommentDocument(doc, null, (binding, generation) => commentAnchor(binding, 1, 10, generation)!);
const agentNode = (agentId: string, label: string) => ({ type: "mention", attrs: { userId: null, agentId, label } });
const content = (...nodes: unknown[]) => ({ type: "doc", content: [{ type: "paragraph", content: [...nodes, { type: "text", text: " when does it ship?" }] }] });
const threadOf = async (who: Identity, threadId: string) => (await inlineThreads(who, doc)).find((t) => t.id === threadId)! as InlineThread;

test("text comments: an agent mention node gets its reply in the thread; an edit asks before sending again", async () => {
  const agent = await newAgent("Ship helper");
  // The mention list offers the agent.
  const offered = await inlineMentionCandidates(paulo, doc, undefined, "ship");
  assert.deepEqual(offered.map((o) => [o.id, o.kind, o.handle]), [[agent, "agent", "ship-helper"]]);
  answering("Friday.", [doc]);
  const threadId = crypto.randomUUID(),
    messageId = crypto.randomUUID();
  const created = (await command(paulo, { action: "thread.create", pageId: doc, threadId, messageId, anchor, content: content(agentNode(agent, "ship-helper")) })) as { agents?: MentionOutcome[] };
  assert.deepEqual(created.agents?.map((a) => a.queued), [true]);
  await drainWorkflows();
  let thread = await threadOf(jonas, threadId);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[1].agentReply!.answer, "Friday.");
  assert.equal(thread.messages[1].author_id, paulo.id);
  assert.equal(thread.messages[0].content!.content![0].content![0].attrs!.agentId, agent);

  // Edit: nothing runs by itself; the answer names the agents to ask about.
  const before = await jobCount();
  const edited = (await command(paulo, { action: "thread.edit", pageId: doc, threadId, messageId, version: 1, content: content(agentNode(agent, "ship-helper"), { type: "text", text: " (Release 1.6)" }) })) as {
    version: number;
    resend: { pageId: string; name: string }[];
  };
  assert.deepEqual(edited.resend.map((r) => [r.pageId, r.name]), [[agent, "Ship helper"]]);
  await drainWorkflows();
  assert.equal(await jobCount(), before, "declining (no resend) runs nothing");
  // Only the author with the current version may send again.
  await assert.rejects(command(jonas, { action: "agent.mention.resend", pageId: doc, threadId, messageId, version: edited.version, agentIds: [agent] }), (e: { status?: number }) => e.status === 403);
  await assert.rejects(command(paulo, { action: "agent.mention.resend", pageId: doc, threadId, messageId, version: 1, agentIds: [agent] }), (e: { status?: number }) => e.status === 409);
  answering("Still Friday.", [doc]);
  const resent = (await command(paulo, { action: "agent.mention.resend", pageId: doc, threadId, messageId, version: edited.version, agentIds: [agent] })) as { agents: MentionOutcome[] };
  assert.deepEqual(resent.agents.map((a) => a.queued), [true]);
  await drainWorkflows();
  thread = await threadOf(jonas, threadId);
  assert.deepEqual(thread.messages.slice(1).map((m) => m.agentReply?.answer), ["Friday.", "Still Friday."], "a new reply, the old one stays");
  // The same version again queues nothing new.
  await command(paulo, { action: "agent.mention.resend", pageId: doc, threadId, messageId, version: edited.version, agentIds: [agent] });
  await drainWorkflows();
  assert.equal((await threadOf(jonas, threadId)).messages.length, 3);
  // An agent's reply can be deleted, not edited.
  const replyId = thread.messages[1].id;
  await assert.rejects(command(paulo, { action: "thread.edit", pageId: doc, threadId, messageId: replyId, version: 1, body: "changed" }), (e: { status?: number }) => e.status === 403);
});

test("renames: mentions show the current handle, an old handle shows renamed and still mentions; a deleted agent shows as deleted", async () => {
  const agent = await newAgent("Release QA");
  answering("Yes.");
  const threadId = crypto.randomUUID();
  await command(paulo, { action: "thread.create", pageId: doc, threadId, messageId: crypto.randomUUID(), anchor, content: content(agentNode(agent, "release-qa")) });
  await drainWorkflows();
  // Held for weeks, then renamed: name and handle change.
  await run("UPDATE agent_versions SET saved_at=? WHERE page_id=?", Date.now() - 30 * 24 * 3600_000, agent);
  await command(paulo, { action: "page.update", pageId: agent, patch: { title: "QA lead" } });
  let thread = await threadOf(jonas, threadId);
  assert.equal(thread.messages[0].content!.content![0].content![0].attrs!.label, "qa-lead");
  assert.equal(thread.messages[1].agentReply!.agent.name, "QA lead");
  // The mention list shows the old handle as renamed.
  const typed = await inlineMentionCandidates(paulo, doc, undefined, "release-q");
  assert.deepEqual(typed.map((o) => [o.id, o.handle, o.renamedFrom]), [[agent, "qa-lead", "release-qa"]]);
  // The old handle in a page comment still reaches the agent.
  assert.deepEqual((await comment(paulo, plan, "@release-qa still there?")).agents?.map((a) => [a.pageId, a.handle]), [[agent, "qa-lead"]]);
  await drainWorkflows();
  // Reserved: another agent cannot take the old handle.
  const other = ((await command(paulo, { action: "agent.create", workspaceId: wid, spaceId: space, title: "Other" })) as { id: string }).id;
  await assert.rejects(command(paulo, { action: "agent.update", pageId: other, name: "Release QA" }), (e: { status?: number }) => e.status === 409);
  // Deleted: "@handle (deleted)" without a link; the reply keeps the last name.
  await command(paulo, { action: "page.delete", pageId: agent });
  thread = await threadOf(jonas, threadId);
  const node = thread.messages[0].content!.content![0].content![0];
  assert.deepEqual([node.attrs!.label, node.attrs!.agentId ?? null], ["qa-lead (deleted)", null]);
  assert.equal(thread.messages[1].agentReply!.agent.name, "QA lead");
  assert.equal(thread.messages[1].agentReply!.agent.deleted, true);
});
