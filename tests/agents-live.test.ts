// Live agent turns (lib/agents/live.ts, openspec add-agents task 5.1): the
// event stream of a turn read to the end, a disconnect mid-run and a
// reattach that gets the rest, the stored run after the buffer, and an
// unreachable personal-agents.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closedPort, defaultScript, startFakeRuntime } from "./helpers/fake-agents-runtime";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-live-"));
process.env.APP_URL = "https://flowplan.example.test";
delete process.env.FLOWPLAN_AI;
const fake = await startFakeRuntime();
process.env.AGENTS_URL = fake.url;
process.env.AGENTS_SERVICE_TOKEN = fake.token;
after(() => fake.close());

const { run, one, all, id } = await import("../lib/db");
const { createWorkspace } = await import("../lib/seed");
const { identityFromToken } = await import("../lib/auth");
const { command } = await import("../lib/api");
const { startAgentTurn, subscribeRun, sseOf } = await import("../lib/agents/live");
import type { SequencedChatEvent } from "../lib/agents/live";
import type { Identity } from "../lib/types";

async function person(name: string, groups: string[] = []): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, JSON.stringify(groups), Date.now() + 3600_000);
  return (await identityFromToken(token))!;
}
const admin = await person("Ada", ["flowplan-admins"]);
const marta = await person("Marta");
await command(admin, { action: "admin.ai", settings: { enabled: true, guests: true, semanticSearch: false, provider: { kind: "ollama", baseUrl: "http://127.0.0.1:9", model: "chat", embeddingModel: "embed" } } });
const wid = await createWorkspace(marta.id, "Team");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const agentPage = ((await command(marta, { action: "agent.create", workspaceId: wid, spaceId: space, title: "Helper" })) as { id: string }).id;

// Collects a run's events until done or error.
function collect(runId: string, afterSeq = 0, stopAt?: (e: SequencedChatEvent) => boolean) {
  const events: SequencedChatEvent[] = [];
  let unsubscribe = () => {};
  const finished = new Promise<SequencedChatEvent[]>((resolve) => {
    unsubscribe = subscribeRun(runId, afterSeq, (e) => {
      events.push(e);
      if (e.event.type === "done" || e.event.type === "error" || stopAt?.(e)) {
        queueMicrotask(() => unsubscribe());
        resolve(events);
      }
    });
  });
  return finished;
}

test("a turn's event stream to the end: text, then done", async () => {
  const started = await startAgentTurn(marta, { pageId: agentPage, message: "Hello" });
  const events = await collect(started.runId);
  assert.deepEqual(events.map((e) => e.event.type), ["text", "text", "text", "done"]);
  assert.equal(events.filter((e) => e.event.type === "text").map((e) => (e.event as { text: string }).text).join(""), "Hello, world.");
  assert.match(sseOf(events[0]), /^id: 1\nevent: text\ndata: \{"type":"text","text":"Hello"\}\n\n$/);
  // Stored once.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await all("SELECT 1 FROM agent_messages WHERE run_id=? AND role='assistant'", started.runId)).length, 1);
});

test("disconnect mid-run, reattach after the last event seen: the rest, nothing twice", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  fake.state.script = async (ctx) => {
    ctx.emit({ type: "tool-call", callId: "c1", tool: "search", input: { query: "x" } });
    ctx.emit({ type: "tool-result", callId: "c1", tool: "search", preview: "none" });
    ctx.emit({ type: "text", text: "First. " });
    await gate;
    ctx.emit({ type: "text", text: "Second." });
  };
  try {
    const started = await startAgentTurn(marta, { pageId: agentPage, message: "Long" });
    // The browser goes away after the first text.
    const first = await collect(started.runId, 0, (e) => e.event.type === "text");
    assert.deepEqual(first.map((e) => e.event.type), ["step", "step", "text"]);
    release();
    const rest = await collect(started.runId, first.at(-1)!.seq);
    assert.deepEqual(rest.map((e) => e.event.type), ["text", "done"]);
    assert.equal(rest[0].seq, first.at(-1)!.seq + 1);
  } finally {
    fake.state.script = defaultScript;
  }
});

test("a run without a live buffer here answers from the stored run", async () => {
  const runId = id();
  const conv = id();
  await run("INSERT INTO agent_conversations(id,page_id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?)", conv, agentPage, marta.id, "x", Date.now(), Date.now());
  await run("INSERT INTO agent_runs(id,page_id,conversation_id,trigger,acting_user_id,status,tokens_in,tokens_out,started_at,finished_at) VALUES(?,?,?,?,?,?,?,?,?,?)", runId, agentPage, conv, "chat", marta.id, "done", 7, 3, Date.now(), Date.now());
  await run("INSERT INTO agent_messages(id,conversation_id,role,content,run_id,created_at) VALUES(?,?,?,?,?,?)", id(), conv, "assistant", "Stored answer", runId, Date.now());
  const events = await collect(runId, 4);
  assert.deepEqual(events.map((e) => e.event), [{ type: "text", text: "Stored answer", full: true }, { type: "done", status: "done", usage: { inputTokens: 7, outputTokens: 3 } }]);
  assert.equal(events[0].seq, 5);
});

test("personal-agents unreachable: agents are unavailable, before any stream", async () => {
  process.env.AGENTS_URL = await closedPort();
  try {
    await assert.rejects(startAgentTurn(marta, { pageId: agentPage, message: "Hi" }), (e: { status?: number; message?: string }) => e.status === 503 && /nicht erreichbar/.test(e.message!));
  } finally {
    process.env.AGENTS_URL = fake.url;
  }
});

// ---- The routes' responses (lib/agents/http.ts) as the browser reads them ----
const { agentChatResponse, agentEventsResponse } = await import("../lib/agents/http");

// Reads SSE from a response until `until` says stop (or the stream ends).
async function readSse(res: Response, until?: (type: string) => boolean) {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const events: { id: number | null; type: string; data: Record<string, unknown> }[] = [];
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (block.startsWith(":")) continue;
      const id = /^id: (\d+)$/m.exec(block)?.[1];
      const data = JSON.parse(/^data: (.*)$/m.exec(block)![1]);
      events.push({ id: id ? Number(id) : null, type: data.type, data });
      if (until?.(data.type)) {
        await reader.cancel();
        return events;
      }
    }
  }
  return events;
}

test("POST …/chat streams run, the answer and done; the browser leaves and reattaches with Last-Event-ID", async () => {
  const res = await agentChatResponse(marta, agentPage, { message: "Hi" }, new AbortController().signal);
  assert.equal(res.headers.get("Content-Type"), "text/event-stream; charset=utf-8");
  const events = await readSse(res);
  assert.deepEqual(events.map((e) => e.type), ["run", "text", "text", "text", "done"]);
  assert.ok(events[0].data.runId && events[0].data.conversationId);

  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  fake.state.script = async (ctx) => {
    ctx.emit({ type: "text", text: "A. " });
    await gate;
    ctx.emit({ type: "text", text: "B." });
  };
  try {
    const browser = new AbortController();
    const live = await agentChatResponse(marta, agentPage, { message: "Long" }, browser.signal);
    const first = await readSse(live, (type) => type === "text");
    browser.abort();
    const runId = String(first[0].data.runId);
    const lastId = first.at(-1)!.id!;
    release();
    const again = await agentEventsResponse(marta, agentPage, runId, String(lastId), new AbortController().signal);
    const rest = await readSse(again);
    assert.deepEqual(rest.map((e) => [e.id, e.type]), [[lastId + 1, "text"], [lastId + 2, "done"]]);
    assert.equal(rest[0].data.text, "B.");
    // Someone else may not follow Marta's run.
    const other = await person("Otto");
    await assert.rejects(agentEventsResponse(other, agentPage, runId, null, new AbortController().signal), (e: { status?: number }) => e.status === 404 || e.status === 403);
  } finally {
    fake.state.script = defaultScript;
  }
});

test("POST …/chat with personal-agents unreachable: refused before the stream", async () => {
  process.env.AGENTS_URL = await closedPort();
  try {
    await assert.rejects(agentChatResponse(marta, agentPage, { message: "Hi" }, new AbortController().signal), (e: { status?: number }) => e.status === 503);
  } finally {
    process.env.AGENTS_URL = fake.url;
  }
});
