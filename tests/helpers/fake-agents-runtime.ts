// A fake personal-agents runtime for tests (openspec add-agents task 3.1):
// an HTTP server that follows personal-agents' runtime-api spec
// (add-agent-runtime) – service token, GET /health, GET /models, POST /runs
// (400 without runToken, 422 for a model that is not allowed, 429 beyond
// the concurrency cap, 202 new / 200 existing), GET /runs/{id},
// POST /runs/{id}/stop and GET /runs/{id}/events as Server-Sent Events with
// increasing ids, Last-Event-ID and ?after. No model: each run follows a
// script the test gives (by default a short answer), which may also call
// Flowplan's MCP endpoint with the run token like the real runtime does.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeEvent = { type: string; [key: string]: unknown };
export type FakeRunBody = {
  runId: string;
  agent: { id: string; version: number; name: string; instructions: string; model: string; maxSteps: number };
  messages: { role: string; content: string }[];
  context: { trigger: string; description: string };
  runToken: string;
};
export type FakeRunContext = {
  body: FakeRunBody;
  emit: (event: FakeEvent) => void;
  signal: AbortSignal;
  // The usage so far; the script adds to it.
  usage: { inputTokens: number; outputTokens: number };
};
// Returns the done status (default "done"); may throw to end with "error".
export type FakeScript = (run: FakeRunContext) => Promise<"done" | "limit" | "error" | void>;

type FakeRun = {
  body: FakeRunBody;
  events: { seq: number; event: FakeEvent }[];
  listeners: Set<() => void>;
  status: "running" | "done" | "stopped" | "limit" | "error";
  usage: { inputTokens: number; outputTokens: number };
  steps: number;
  abort: AbortController;
  startedAt: number;
  finishedAt: number | null;
};

export const defaultScript: FakeScript = async ({ emit, usage }) => {
  emit({ type: "step", n: 1, finishReason: "stop" });
  for (const text of ["Hello", ", ", "world."]) emit({ type: "text", text });
  usage.inputTokens += 120;
  usage.outputTokens += 30;
};

export async function startFakeRuntime(options: { token?: string; models?: { id: string; provider: string; default?: boolean }[]; maxConcurrent?: number; script?: FakeScript } = {}) {
  const token = options.token ?? "service-token";
  const models = options.models ?? [
    { id: "google:gemini-flash-lite-latest", provider: "google", default: true },
    { id: "ollama:llama3.2", provider: "ollama" },
  ];
  const state = {
    script: options.script ?? defaultScript,
    maxConcurrent: options.maxConcurrent ?? 4,
    runs: new Map<string, FakeRun>(),
    starts: 0,
    requests: [] as { method: string; path: string; lastEventId?: string }[],
    // Split every SSE event over two writes (tests the client's parser).
    splitChunks: true,
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let text = "";
      req.on("data", (c) => (text += c));
      req.on("end", () => resolve(text));
    });
  const statusOf = (id: string, run: FakeRun) => ({
    runId: id,
    agentId: run.body.agent.id,
    status: run.status,
    steps: run.steps,
    usage: run.usage,
    startedAt: new Date(run.startedAt).toISOString(),
    finishedAt: run.finishedAt ? new Date(run.finishedAt).toISOString() : null,
  });
  const running = () => [...state.runs.values()].filter((r) => r.status === "running").length;

  function push(run: FakeRun, event: FakeEvent) {
    if (run.events.at(-1)?.event.type === "done") return;
    if (event.type === "step") run.steps = Math.max(run.steps, Number(event.n) || 0);
    run.events.push({ seq: run.events.length + 1, event });
    for (const l of run.listeners) l();
  }
  function finish(run: FakeRun, status: FakeRun["status"], error?: string) {
    if (run.status !== "running") return;
    run.status = status;
    run.finishedAt = Date.now();
    push(run, { type: "done", status, steps: run.steps, usage: { ...run.usage }, ...(error ? { error } : {}) });
  }
  async function execute(run: FakeRun) {
    try {
      const result = await state.script({ body: run.body, emit: (e) => run.status === "running" && push(run, e), signal: run.abort.signal, usage: run.usage });
      finish(run, result || "done");
    } catch (e) {
      if (run.abort.signal.aborted) return;
      finish(run, "error", e instanceof Error ? e.message : "error");
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://fake");
    state.requests.push({ method: req.method || "", path: url.pathname, lastEventId: req.headers["last-event-id"] as string | undefined });
    if (req.method === "GET" && url.pathname === "/health") return json(res, 200, { ok: true });
    if (req.headers.authorization !== `Bearer ${token}`) return json(res, 401, { error: "unauthorized" });
    if (req.method === "GET" && url.pathname === "/models") return json(res, 200, { models });
    if (req.method === "POST" && url.pathname === "/runs") {
      let body: FakeRunBody;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        return json(res, 400, { error: "invalid JSON" });
      }
      for (const field of ["runId", "agent", "messages", "context", "runToken"] as const)
        if (!body[field]) return json(res, 400, { error: `${field} is required` });
      const existing = state.runs.get(body.runId);
      if (existing) return json(res, 200, { runId: body.runId, status: existing.status });
      // Like personal-agents: the model is required (a string), never filled in here.
      const model = body.agent.model;
      if (typeof model !== "string" || !model) return json(res, 400, { error: "agent.model is required" });
      if (!models.some((m) => m.id === model)) return json(res, 422, { error: `model not allowed: ${body.agent.model}` });
      if (running() >= state.maxConcurrent) return json(res, 429, { error: "too many runs" });
      const run: FakeRun = { body, events: [], listeners: new Set(), status: "running", usage: { inputTokens: 0, outputTokens: 0 }, steps: 0, abort: new AbortController(), startedAt: Date.now(), finishedAt: null };
      state.runs.set(body.runId, run);
      state.starts++;
      push(run, { type: "start", model, tools: [] });
      void execute(run);
      return json(res, 202, { runId: body.runId, status: "running" });
    }
    const match = /^\/runs\/([^/]+)(\/events|\/stop)?$/.exec(url.pathname);
    const run = match ? state.runs.get(decodeURIComponent(match[1])) : undefined;
    if (match && !run) return json(res, 404, { error: "unknown run" });
    if (run && req.method === "GET" && !match![2]) return json(res, 200, statusOf(match![1], run));
    if (run && req.method === "POST" && match![2] === "/stop") {
      if (run.status === "running") {
        run.abort.abort();
        finish(run, "stopped");
      }
      return json(res, 200, statusOf(match![1], run));
    }
    if (run && req.method === "GET" && match![2] === "/events") {
      const after = Number(req.headers["last-event-id"] ?? url.searchParams.get("after") ?? 0) || 0;
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
      res.flushHeaders();
      let sent = after;
      const flush = () => {
        while (sent < run.events.length) {
          const { seq, event } = run.events[sent];
          const text = `id: ${seq}\ndata: ${JSON.stringify(event)}\n\n`;
          if (state.splitChunks) {
            const cut = Math.floor(text.length / 2);
            res.write(text.slice(0, cut));
            res.write(text.slice(cut));
          } else res.write(text);
          sent = seq;
          if (event.type === "done") {
            run.listeners.delete(flush);
            res.end();
            return;
          }
        }
      };
      run.listeners.add(flush);
      req.on("close", () => run.listeners.delete(flush));
      flush();
      return;
    }
    json(res, 404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    token,
    state,
    // Cuts every open event stream (a dropped connection).
    dropStreams() {
      server.closeAllConnections();
    },
    async close() {
      for (const r of state.runs.values()) r.abort.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// A closed localhost port: nothing answers there.
export async function closedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}
