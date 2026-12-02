// The client for personal-agents' runtime API (openspec add-agents design
// §14; the API itself is personal-agents' spec runtime-api): the models a
// run may use, starting a run, following its events (Server-Sent Events,
// resumable with Last-Event-ID) and stopping it. personal-agents is reached
// only on the internal network at AGENTS_URL with AGENTS_SERVICE_TOKEN.
import { HttpError } from "../auth";
import { agentsServiceToken, agentsUrl } from "./config";
import type { AgentTrigger } from "./types";

export const AGENTS_UNAVAILABLE = "Agenten sind gerade nicht erreichbar. Versuche es später noch einmal.";
const unavailable = () => new HttpError(503, AGENTS_UNAVAILABLE);
// Calls other than the event stream: the runtime answers at once.
const CALL_TIMEOUT_MS = 10_000;

export type RuntimeModel = { id: string; provider: string; default?: boolean };
export type RunRequest = {
  runId: string;
  agent: { id: string; version: number; name: string; instructions: string; model: string; maxSteps: number };
  messages: { role: "user" | "assistant"; content: string }[];
  context: { trigger: AgentTrigger; description: string };
  runToken: string;
};
export type RunUsage = { inputTokens: number; outputTokens: number };
export type RuntimeEvent =
  | { type: "start"; model: string; tools: string[] }
  | { type: "text"; text: string }
  | { type: "tool-call"; callId: string; tool: string; input: unknown }
  | { type: "tool-result"; callId: string; tool: string; preview: string }
  | { type: "tool-error"; callId: string; tool: string; error: string }
  | { type: "suggestion"; callId: string; tool: string; suggestionId: string; summary: string }
  | { type: "step"; n: number; finishReason: string }
  | { type: "done"; status: "done" | "stopped" | "limit" | "error"; steps: number; usage: RunUsage; error?: string };
export type SequencedEvent = { seq: number; event: RuntimeEvent };
export type RunStatus = {
  runId: string;
  agentId?: string;
  status: string;
  steps?: number;
  usage?: RunUsage;
  startedAt?: string | number;
  finishedAt?: string | number | null;
  error?: string;
};

function base() {
  const url = agentsUrl();
  if (!url) throw unavailable();
  return url;
}
const headers = (extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${agentsServiceToken()}`,
  ...extra,
});

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(`${base()}${path}`, {
      ...init,
      headers: headers(init.body ? { "Content-Type": "application/json" } : {}),
      signal: init.signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
      redirect: "error",
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw unavailable();
  }
}
async function jsonOf<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw unavailable();
  }
}
async function errorText(res: Response) {
  try {
    const body = (await res.json()) as { error?: unknown; message?: unknown };
    return String(body.error ?? body.message ?? "");
  } catch {
    return "";
  }
}

// The model a run uses: the agent's own, or the runtime's default when none is
// chosen or the chosen one is no longer offered (agent-pages "Model and
// limits"; Setup shows a warning then). personal-agents requires a model
// name in every run request, so it is resolved here, before anything starts.
export async function runModel(chosen: string | null): Promise<string> {
  const models = await runtimeModels();
  if (chosen && models.some((m) => m.id === chosen)) return chosen;
  const model = (models.find((m) => m.default) ?? models[0])?.id;
  if (!model) throw unavailable();
  return model;
}

// GET /models: the models a run may use (the model choice in Setup).
export async function runtimeModels(): Promise<RuntimeModel[]> {
  const res = await call("/models");
  if (!res.ok) throw unavailable();
  const body = await jsonOf<{ models?: RuntimeModel[] }>(res);
  return Array.isArray(body.models) ? body.models.filter((m) => m && typeof m.id === "string") : [];
}

// POST /runs: 202 for a new run, 200 for a runId that exists already (a
// retry starts nothing new). 422: the model is not allowed; 429: the
// runtime runs as many runs as it may.
export async function startRun(request: RunRequest): Promise<{ runId: string; status: string; existing: boolean }> {
  const res = await call("/runs", { method: "POST", body: JSON.stringify(request) });
  if (res.status === 202 || res.status === 200) {
    const body = await jsonOf<{ runId?: string; status?: string }>(res);
    return { runId: body.runId || request.runId, status: body.status || "running", existing: res.status === 200 };
  }
  if (res.status === 422) throw new HttpError(422, `Das Modell ${request.agent.model ?? ""} wird von personal-agents nicht angeboten.`.replace("  ", " "));
  if (res.status === 429) throw new HttpError(429, "Gerade laufen zu viele Agenten. Versuche es gleich noch einmal.");
  if (res.status === 400) {
    console.error("personal-agents refused a run request", await errorText(res));
    throw new HttpError(500, "Der Agent konnte nicht gestartet werden.");
  }
  // 401 (wrong service token), 5xx: not usable now.
  if (res.status === 401) console.error("personal-agents refused the service token (AGENTS_SERVICE_TOKEN)");
  throw unavailable();
}

// GET /runs/{id}
export async function runStatus(runId: string): Promise<RunStatus | null> {
  const res = await call(`/runs/${encodeURIComponent(runId)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw unavailable();
  return await jsonOf<RunStatus>(res);
}

// POST /runs/{id}/stop: ends the run with done status "stopped"; a run that
// ended answers with its status, an unknown one is null.
export async function stopRun(runId: string): Promise<RunStatus | null> {
  const res = await call(`/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
  if (res.status === 404) return null;
  if (!res.ok) throw unavailable();
  return await jsonOf<RunStatus>(res);
}

// GET /runs/{id}/events from after event `after`: each event with its
// sequence number (the SSE id), until the stream closes after `done` or
// drops. A drop ends the iteration without `done`; the caller resumes with
// the last sequence number it saw.
export async function* runEvents(runId: string, after = 0, signal?: AbortSignal): AsyncGenerator<SequencedEvent> {
  let res: Response;
  try {
    res = await fetch(`${base()}/runs/${encodeURIComponent(runId)}/events`, {
      headers: headers({ Accept: "text/event-stream", ...(after > 0 ? { "Last-Event-ID": String(after) } : {}) }),
      signal,
      redirect: "error",
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw unavailable();
  }
  if (res.status === 404) throw new HttpError(404, "Lauf nicht gefunden.");
  if (!res.ok || !res.body) throw unavailable();
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let seq = after;
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<string>;
      try {
        chunk = await reader.read();
      } catch {
        return;
      }
      if (chunk.done) return;
      buffer += chunk.value;
      // Events end with a blank line (\n\n, also \r\n\r\n).
      buffer = buffer.replace(/\r\n/g, "\n");
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const parsed = parseBlock(block);
        if (!parsed) continue;
        const n = parsed.id ?? seq + 1;
        if (n <= seq) continue;
        seq = n;
        yield { seq: n, event: parsed.event };
        if (parsed.event.type === "done") return;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

// One SSE block: `id:` and `data:` lines (data may span several lines);
// comments (":") and blocks without data are skipped.
export function parseBlock(block: string): { id?: number; event: RuntimeEvent } | null {
  let id: number | undefined;
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "id" && /^\d+$/.test(value)) id = Number(value);
    else if (field === "data") data.push(value);
  }
  if (!data.length) return null;
  try {
    const event = JSON.parse(data.join("\n")) as RuntimeEvent;
    if (!event || typeof event !== "object" || typeof event.type !== "string") return null;
    return { id, event };
  } catch {
    return null;
  }
}
