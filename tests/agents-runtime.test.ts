// Contract test of the runtime client (lib/agents/runtime.ts) against a fake
// personal-agents that follows its runtime-api spec (openspec add-agents
// task 3.1): start, an idempotent retry, resuming after event n, stop, a
// refused model (422), too many runs (429) and an unreachable runtime.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closedPort, startFakeRuntime, type FakeScript } from "./helpers/fake-agents-runtime";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-runtime-"));
const fake = await startFakeRuntime();
process.env.AGENTS_URL = fake.url;
process.env.AGENTS_SERVICE_TOKEN = fake.token;
const { runtimeModels, startRun, runEvents, stopRun, runStatus, parseBlock, AGENTS_UNAVAILABLE } = await import("../lib/agents/runtime");
after(() => fake.close());

let n = 0;
const request = (over: Record<string, unknown> = {}) => ({
  runId: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  agent: { id: "agent-1", version: 3, name: "Release QA assistant", instructions: "Help.", model: "google:gemini-flash-lite-latest", maxSteps: 10 },
  messages: [{ role: "user" as const, content: "Which cases failed?" }],
  context: { trigger: "chat" as const, description: "Space Complaints app" },
  runToken: "fprun_test",
  ...over,
});
async function collect(runId: string, afterSeq = 0) {
  const out: { seq: number; type: string; event: Record<string, unknown> }[] = [];
  for await (const e of runEvents(runId, afterSeq)) out.push({ seq: e.seq, type: e.event.type, event: e.event as Record<string, unknown> });
  return out;
}
// A script held at a gate until the test opens it.
function gated() {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const script: FakeScript = async ({ emit, usage, signal }) => {
    emit({ type: "tool-call", callId: "c1", tool: "search", input: { query: "failed" } });
    emit({ type: "tool-result", callId: "c1", tool: "search", preview: "3 results" });
    emit({ type: "step", n: 1, finishReason: "tool-calls" });
    usage.inputTokens += 50;
    await Promise.race([gate, new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))]);
    for (const text of ["Two ", "cases ", "failed."]) emit({ type: "text", text });
    emit({ type: "step", n: 2, finishReason: "stop" });
    usage.inputTokens += 70;
    usage.outputTokens += 20;
  };
  return { script, open: () => open() };
}

test("SSE blocks: id and data lines, comments and multi-line data", () => {
  assert.deepEqual(parseBlock('id: 4\ndata: {"type":"text","text":"a"}'), { id: 4, event: { type: "text", text: "a" } });
  assert.deepEqual(parseBlock(': keep-alive'), null);
  assert.deepEqual(parseBlock('data: {"type":\ndata: "step","n":1,"finishReason":"stop"}'), { id: undefined, event: { type: "step", n: 1, finishReason: "stop" } });
});

test("models: the runtime's list", async () => {
  const models = await runtimeModels();
  assert.deepEqual(models.map((m) => m.id), ["google:gemini-flash-lite-latest", "ollama:llama3.2"]);
  assert.equal(models.find((m) => m.default)?.id, "google:gemini-flash-lite-latest");
});

test("start, follow to done, and an idempotent retry starts nothing new", async () => {
  const body = request();
  const started = await startRun(body);
  assert.deepEqual(started, { runId: body.runId, status: "running", existing: false });
  const starts = fake.state.starts;
  const again = await startRun(body);
  assert.equal(again.existing, true);
  assert.equal(fake.state.starts, starts, "no second run");
  const events = await collect(body.runId);
  assert.deepEqual(events.map((e) => e.type), ["start", "step", "text", "text", "text", "done"]);
  assert.deepEqual(events.map((e) => e.seq), [1, 2, 3, 4, 5, 6]);
  assert.equal(events.filter((e) => e.type === "text").map((e) => e.event.text).join(""), "Hello, world.");
  assert.deepEqual(events.at(-1)!.event.usage, { inputTokens: 120, outputTokens: 30 });
  // An ended run: all events again up to done, and the stream closes.
  assert.equal((await collect(body.runId)).length, 6);
  assert.equal((await runStatus(body.runId))!.status, "done");
});

test("resuming after event n: nothing repeated or lost, Last-Event-ID sent", async () => {
  const { script, open } = gated();
  fake.state.script = script;
  try {
    const body = request();
    await startRun(body);
    const first: number[] = [];
    // The connection drops after event 3 (the tool result).
    for await (const e of runEvents(body.runId)) {
      first.push(e.seq);
      if (e.seq === 3) {
        fake.dropStreams();
      }
    }
    assert.deepEqual(first.slice(0, 3), [1, 2, 3]);
    const last = first.at(-1)!;
    open();
    const rest = await collect(body.runId, last);
    assert.equal(rest[0].seq, last + 1);
    const all = [...first, ...rest.map((e) => e.seq)];
    assert.deepEqual(all, [...all.keys()].map((i) => i + 1), "every event once, in order");
    assert.equal(rest.at(-1)!.type, "done");
    assert.ok(fake.state.requests.some((r) => r.path.endsWith("/events") && r.lastEventId === String(last)));
  } finally {
    fake.state.script = (await import("./helpers/fake-agents-runtime")).defaultScript;
  }
});

test("stop: done with status stopped and the tokens so far; stopping again changes nothing; unknown run", async () => {
  const { script } = gated();
  fake.state.script = script;
  try {
    const body = request();
    await startRun(body);
    const stopped = await stopRun(body.runId);
    assert.equal(stopped!.status, "stopped");
    const events = await collect(body.runId);
    const done = events.at(-1)!;
    assert.equal(done.type, "done");
    assert.equal(done.event.status, "stopped");
    assert.equal((done.event.usage as { inputTokens: number }).inputTokens, 50);
    assert.equal((await stopRun(body.runId))!.status, "stopped");
    assert.equal(await stopRun("00000000-0000-4000-8000-ffffffffffff"), null);
  } finally {
    fake.state.script = (await import("./helpers/fake-agents-runtime")).defaultScript;
  }
});

test("a model the runtime does not offer: 422, no run", async () => {
  const body = request({ agent: { ...request().agent, model: "anthropic:claude-x" } });
  await assert.rejects(startRun(body), (e: { status?: number; message?: string }) => e.status === 422 && /anthropic:claude-x/.test(e.message!));
  assert.equal(fake.state.runs.has(body.runId), false);
});

test("too many runs: 429", async () => {
  const { script, open } = gated();
  fake.state.script = script;
  fake.state.maxConcurrent = 1;
  try {
    const first = request();
    await startRun(first);
    await assert.rejects(startRun(request()), (e: { status?: number }) => e.status === 429);
    open();
    await collect(first.runId);
  } finally {
    fake.state.maxConcurrent = 4;
    fake.state.script = (await import("./helpers/fake-agents-runtime")).defaultScript;
  }
});

test("a wrong service token or an unreachable runtime: agents are unavailable", async () => {
  process.env.AGENTS_SERVICE_TOKEN = "wrong";
  try {
    await assert.rejects(startRun(request()), (e: { status?: number; message?: string }) => e.status === 503 && e.message === AGENTS_UNAVAILABLE);
  } finally {
    process.env.AGENTS_SERVICE_TOKEN = fake.token;
  }
  process.env.AGENTS_URL = await closedPort();
  try {
    await assert.rejects(startRun(request()), (e: { status?: number; message?: string }) => e.status === 503 && e.message === AGENTS_UNAVAILABLE);
    await assert.rejects(runtimeModels(), (e: { status?: number }) => e.status === 503);
    await assert.rejects(collect("x"), (e: { status?: number }) => e.status === 503);
  } finally {
    process.env.AGENTS_URL = fake.url;
  }
});
