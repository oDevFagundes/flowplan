// What the agent page's tabs read (openspec add-agents design §12): the
// person's own conversations with their runs, steps, suggestions and
// changes (Chat), the models personal-agents offers and the choices of
// "Who can use it" (Setup), the versions (Setup), and the runs with their
// 30-day totals and each run's tool calls (Activity, editors only).
//
// A conversation belongs to the person who started it; editors of the
// agent read runs in the Activity tab, where a tool result is hidden when
// it came from a page or record the viewer may not read.
import { z } from "zod";
import { all, one } from "../db";
import { HttpError } from "../auth";
import { pageRole, requirePage } from "../permissions";
import { requireRow } from "../row-documents";
import { directoryKey, directoryName, isDirectoryKey, MAX_DIRECTORY_NAME, type GroupChoice } from "../group-keys";
import type { Identity } from "../types";
import type { ToolPreview } from "../tools/catalog";
import { agentVersions, requireAgent } from "./store";
import { runtimeModels, type RuntimeModel } from "./runtime";

const DAY = 24 * 3600_000;
const uuid = z.uuid();
const parseJson = <T>(text: string | null | undefined, fallback: T): T => {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

// The page or record a change landed on, from a tool's result or its preview.
export type ChangeLink = { pageId: string; rowId?: string; title?: string };
function linkOf(tool: string, result: unknown, preview?: ToolPreview | null): ChangeLink | null {
  const r = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && uuid.safeParse(v).success ? v : undefined);
  if (str(r.databaseId) && str(r.id)) return { pageId: str(r.databaseId)!, rowId: str(r.id) };
  if (tool === "create_page" && str(r.id)) return { pageId: str(r.id)! };
  if (str(r.pageId)) return { pageId: str(r.pageId)!, ...(str(r.recordId) ? { rowId: str(r.recordId) } : {}) };
  if (preview?.target?.pageId) return { pageId: preview.target.pageId, ...(preview.target.rowId ? { rowId: preview.target.rowId } : {}) };
  return null;
}

// ---- Chat: the person's own conversations ----

export async function agentConversations(user: Identity, pageId: string) {
  const { page } = await requireAgent(user, pageId);
  const rows = await all<{ id: string; title: string; updated_at: number }>(
    "SELECT id,title,updated_at FROM agent_conversations WHERE page_id=? AND user_id=? ORDER BY updated_at DESC LIMIT 50",
    page.id,
    user.id,
  );
  return { conversations: rows.map((c) => ({ id: c.id, title: c.title, updatedAt: Number(c.updated_at) })) };
}

export type ChatStep = { n: number; tool: string; input: unknown; mode: string; outcome: string; undo: "available" | "undone" | null; link: ChangeLink | null };
export type ChatSuggestion = {
  id: string;
  stepN: number;
  tool: string;
  summary: string;
  where: string;
  state: "open" | "applied" | "discarded" | "failed";
  error: string | null;
  link: ChangeLink | null;
};
export type ChatRun = { id: string; status: string; model: string; tokensIn: number; tokensOut: number; error: string | null; steps: ChatStep[]; suggestions: ChatSuggestion[] };

export async function runsOf(runIds: string[]): Promise<Record<string, ChatRun>> {
  if (!runIds.length) return {};
  const marks = runIds.map(() => "?").join(",");
  const runs = await all<{ id: string; status: string; model: string; tokens_in: number; tokens_out: number; error: string | null }>(
    `SELECT id,status,model,tokens_in,tokens_out,error FROM agent_runs WHERE id IN (${marks})`,
    ...runIds,
  );
  const steps = await all<{ run_id: string; n: number; tool: string; input: string; mode: string; outcome: string; undo: string | null; result: string }>(
    `SELECT run_id,n,tool,input,mode,outcome,undo,result FROM agent_steps WHERE run_id IN (${marks}) ORDER BY run_id,n`,
    ...runIds,
  );
  const suggestions = await all<{ id: string; run_id: string; step_n: number; tool: string; preview: string; state: ChatSuggestion["state"]; result: string | null }>(
    `SELECT id,run_id,step_n,tool,preview,state,result FROM agent_suggestions WHERE run_id IN (${marks}) ORDER BY created_at,step_n`,
    ...runIds,
  );
  const out: Record<string, ChatRun> = {};
  for (const r of runs)
    out[r.id] = { id: r.id, status: r.status, model: r.model, tokensIn: Number(r.tokens_in), tokensOut: Number(r.tokens_out), error: r.error, steps: [], suggestions: [] };
  for (const s of steps) {
    const undo = parseJson<{ undone?: boolean } | null>(s.undo, null);
    out[s.run_id]?.steps.push({
      n: Number(s.n),
      tool: s.tool,
      input: parseJson(s.input, {}),
      mode: s.mode,
      outcome: s.outcome,
      undo: undo ? (undo.undone ? "undone" : "available") : null,
      link: s.outcome === "applied" ? linkOf(s.tool, parseJson(s.result, null), null) : null,
    });
  }
  for (const s of suggestions) {
    const preview = parseJson<ToolPreview | null>(s.preview, null);
    const result = parseJson<Record<string, unknown> | null>(s.result, null);
    const cells = preview?.view?.cells?.length ? preview.view.cells.map((c) => `${c.name}: ${c.value}`).join(" · ") : "";
    out[s.run_id]?.suggestions.push({
      id: s.id,
      stepN: Number(s.step_n),
      tool: s.tool,
      summary: preview?.summary || s.tool,
      where: [preview?.view?.target, cells].filter(Boolean).join(" · "),
      state: s.state,
      error: s.state === "failed" && typeof result?.error === "string" ? result.error : null,
      link: s.state === "applied" ? linkOf(s.tool, result, preview) : null,
    });
  }
  return out;
}

export async function agentConversation(user: Identity, pageId: string, conversationId: string) {
  const { page } = await requireAgent(user, pageId);
  const conv = await one<{ id: string; page_id: string; user_id: string; title: string }>("SELECT id,page_id,user_id,title FROM agent_conversations WHERE id=?", uuid.parse(conversationId));
  // Other people's conversations stay theirs (agent-conversations "Chat on the agent page").
  if (!conv || conv.page_id !== page.id || conv.user_id !== user.id) throw new HttpError(404, "Unterhaltung nicht gefunden.");
  const messages = await all<{ id: string; role: "user" | "assistant"; content: string; run_id: string | null; created_at: number }>(
    "SELECT id,role,content,run_id,created_at FROM agent_messages WHERE conversation_id=? ORDER BY created_at,role DESC LIMIT 400",
    conv.id,
  );
  const runIds = [...new Set(messages.map((m) => m.run_id).filter((r): r is string => !!r))];
  return {
    id: conv.id,
    title: conv.title,
    messages: messages.map((m) => ({ id: m.id, role: m.role, content: m.content, runId: m.run_id, createdAt: Number(m.created_at) })),
    runs: await runsOf(runIds),
  };
}

// ---- Setup: models, choices, versions ----

// The models personal-agents offers. When it cannot be reached, Setup still
// opens: no list, and the note says so.
export async function agentModels(user: Identity, pageId: string) {
  const { agent } = await requireAgent(user, pageId);
  let models: RuntimeModel[] = [];
  let available = true;
  try {
    models = await runtimeModels();
  } catch {
    available = false;
  }
  const fallback = models.find((m) => m.default) ?? models[0] ?? null;
  return {
    available,
    models,
    defaultModel: fallback?.id ?? null,
    // The chosen model is no longer offered: runs use the default.
    missing: available && agent.model && !models.some((m) => m.id === agent.model) ? agent.model : null,
  };
}

// Names for an access list: "user:<id>", workspace groups, directory groups.
async function accessNames(keys: string[]) {
  const out: { key: string; name: string }[] = [];
  for (const key of keys.slice(0, 200)) {
    if (key.startsWith("user:")) {
      const u = await one<{ name: string }>("SELECT name FROM users WHERE id=?", key.slice(5));
      out.push({ key, name: u?.name || "?" });
    } else if (isDirectoryKey(key)) out.push({ key, name: directoryName(key) });
    else {
      const g = await one<{ name: string }>("SELECT name FROM groups WHERE id=?", key);
      out.push({ key, name: g?.name || "?" });
    }
  }
  return out;
}
export async function agentAccessNames(keys: string[]) {
  return (await accessNames(keys)).map((a) => a.name);
}

// People and groups for "Selected people and groups" (editors only).
export async function agentChoices(user: Identity, pageId: string) {
  const { page, agent } = await requireAgent(user, pageId, true);
  const people = await all<{ id: string; name: string; email: string }>(
    "SELECT u.id,u.name,u.email FROM members m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? ORDER BY u.name LIMIT 2000",
    page.workspace_id,
  );
  const groups: GroupChoice[] = [
    ...(
      await all<{ id: string; name: string; members: number }>(
        "SELECT g.id,g.name,(SELECT COUNT(*) FROM group_members m WHERE m.group_id=g.id) members FROM groups g WHERE g.workspace_id=? ORDER BY g.name LIMIT 2000",
        page.workspace_id,
      )
    ).map((g) => ({ id: g.id, name: g.name, workspace: null, directory: false, members: Number(g.members) })),
    ...[...new Set([...(await all<{ sso_group: string }>("SELECT DISTINCT sso_group FROM sso_mappings LIMIT 2000")).map((m) => m.sso_group), ...agent.access.keys.filter(isDirectoryKey).map(directoryName)])]
      .filter((name) => name && name.length <= MAX_DIRECTORY_NAME)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ id: directoryKey(name), name, workspace: null, directory: true, members: 0 })),
  ];
  return { people, groups, selected: await accessNames(agent.access.keys) };
}

export async function agentVersionList(user: Identity, pageId: string) {
  const rows = await agentVersions(user, pageId);
  const ids = [...new Set(rows.map((r) => r.saved_by).filter((x): x is string => !!x))];
  const names = new Map(
    ids.length ? (await all<{ id: string; name: string }>(`SELECT id,name FROM users WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)).map((u) => [u.id, u.name]) : [],
  );
  return {
    versions: rows.map((r) => ({
      version: Number(r.version),
      savedBy: r.saved_by ? (names.get(r.saved_by) ?? null) : null,
      savedVia: r.saved_via,
      savedAt: Number(r.saved_at),
      snapshot: parseJson<Record<string, unknown>>(r.snapshot, {}),
    })),
  };
}

// ---- Activity (editors) ----

async function requireEditor(user: Identity, pageId: string) {
  return await requireAgent(user, pageId, true);
}

// Runs of the last 30 days, for the tab's count.
export async function agentRunCount(pageId: string, now = Date.now()) {
  return Number((await one<{ n: number }>("SELECT COUNT(*) n FROM agent_runs WHERE page_id=? AND started_at>?", pageId, now - 30 * DAY))?.n ?? 0);
}

export async function agentActivity(user: Identity, pageId: string, now = Date.now()) {
  const { page } = await requireEditor(user, pageId);
  const since = now - 30 * DAY;
  const totals = await one<{ conversations: number; runs: number; tokens: number }>(
    "SELECT COUNT(DISTINCT conversation_id) conversations,COUNT(*) runs,COALESCE(SUM(tokens_in+tokens_out),0) tokens FROM agent_runs WHERE page_id=? AND started_at>?",
    page.id,
    since,
  );
  const applied = await one<{ n: number }>(
    "SELECT (SELECT COUNT(*) FROM agent_suggestions s JOIN agent_runs r ON r.id=s.run_id WHERE r.page_id=? AND r.started_at>? AND s.state='applied') + (SELECT COUNT(*) FROM agent_steps s JOIN agent_runs r ON r.id=s.run_id WHERE r.page_id=? AND r.started_at>? AND s.outcome='applied') n",
    page.id,
    since,
    page.id,
    since,
  );
  const waiting = await one<{ n: number }>("SELECT COUNT(*) n FROM agent_suggestions s JOIN agent_runs r ON r.id=s.run_id WHERE r.page_id=? AND s.state='open'", page.id);
  const runs = await all<{
    id: string;
    trigger: string;
    status: string;
    started_at: number;
    finished_at: number | null;
    tokens_in: number;
    tokens_out: number;
    model: string;
    person: string | null;
    request: string | null;
    tools: number;
    applied: number;
    open: number;
  }>(
    `SELECT r.id,r.trigger,r.status,r.started_at,r.finished_at,r.tokens_in,r.tokens_out,r.model,u.name person,
       (SELECT content FROM agent_messages m WHERE m.run_id=r.id AND m.role='user' ORDER BY created_at LIMIT 1) request,
       (SELECT COUNT(*) FROM agent_steps s WHERE s.run_id=r.id AND s.tool<>'load_skill') tools,
       (SELECT COUNT(*) FROM agent_steps s WHERE s.run_id=r.id AND s.outcome='applied') + (SELECT COUNT(*) FROM agent_suggestions s WHERE s.run_id=r.id AND s.state='applied') applied,
       (SELECT COUNT(*) FROM agent_suggestions s WHERE s.run_id=r.id AND s.state='open') open
     FROM agent_runs r LEFT JOIN users u ON u.id=r.acting_user_id WHERE r.page_id=? ORDER BY r.started_at DESC LIMIT 100`,
    page.id,
  );
  return {
    totals: {
      conversations: Number(totals?.conversations ?? 0),
      runs: Number(totals?.runs ?? 0),
      applied: Number(applied?.n ?? 0),
      waiting: Number(waiting?.n ?? 0),
      tokens: Number(totals?.tokens ?? 0),
    },
    runs: runs.map((r) => ({
      id: r.id,
      trigger: r.trigger,
      status: r.status,
      startedAt: Number(r.started_at),
      finishedAt: r.finished_at === null ? null : Number(r.finished_at),
      tokens: Number(r.tokens_in) + Number(r.tokens_out),
      model: r.model,
      person: r.person,
      request: (r.request || "").slice(0, 200),
      tools: Number(r.tools),
      applied: Number(r.applied),
      open: Number(r.open),
    })),
  };
}

// Whether `user` may read every page and record a step returned.
function readableBy(user: Identity) {
  const pages = new Map<string, boolean>();
  const rows = new Map<string, boolean>();
  const page = async (pageId: string) => {
    if (!pages.has(pageId))
      pages.set(
        pageId,
        await requirePage(user, pageId).then(
          () => true,
          () => false,
        ),
      );
    return pages.get(pageId)!;
  };
  const row = async (rowId: string) => {
    if (!rows.has(rowId)) {
      const r = await one<{ page_id: string }>("SELECT page_id FROM rows WHERE id=?", rowId);
      rows.set(
        rowId,
        !!r &&
          (await requireRow(user, r.page_id, rowId).then(
            () => true,
            () => false,
          )),
      );
    }
    return rows.get(rowId)!;
  };
  return async (returned: { pages?: string[]; rows?: string[] }) => {
    for (const p of returned.pages ?? []) if (!(await page(p))) return false;
    for (const r of returned.rows ?? []) if (!(await row(r))) return false;
    return true;
  };
}

export async function agentRunDetail(user: Identity, pageId: string, runId: string) {
  const { page } = await requireAgent(user, pageId);
  const r = await one<{
    id: string;
    page_id: string;
    trigger: string;
    status: string;
    model: string;
    acting_user_id: string | null;
    person: string | null;
    started_at: number;
    finished_at: number | null;
    tokens_in: number;
    tokens_out: number;
    error: string | null;
    agent_version: number;
  }>("SELECT r.*,u.name person FROM agent_runs r LEFT JOIN users u ON u.id=r.acting_user_id WHERE r.id=?", uuid.parse(runId));
  if (!r || r.page_id !== page.id) throw new HttpError(404, "Lauf nicht gefunden.");
  // The person it ran for, or an editor of the agent.
  if (r.acting_user_id !== user.id) {
    const role = await pageRole(user, page);
    if (role !== "owner" && role !== "editor") throw new HttpError(403, "Keine Berechtigung für diese Seite.");
  }
  const mayRead = readableBy(user);
  const steps = await all<{ n: number; tool: string; input: string; result: string; mode: string; outcome: string; returned: string; ms: number }>(
    "SELECT n,tool,input,result,mode,outcome,returned,ms FROM agent_steps WHERE run_id=? ORDER BY n",
    r.id,
  );
  const shown = [];
  for (const s of steps) {
    const visible = await mayRead(parseJson<{ pages?: string[]; rows?: string[] }>(s.returned, {}));
    shown.push({
      n: Number(s.n),
      tool: s.tool,
      input: parseJson(s.input, {}),
      mode: s.mode,
      outcome: s.outcome,
      ms: Math.round(Number(s.ms)),
      // A result from a page or record the viewer may not read is hidden.
      result: visible ? s.result : null,
      hidden: !visible,
    });
  }
  const messages = await all<{ role: string; content: string }>("SELECT role,content FROM agent_messages WHERE run_id=? ORDER BY created_at,role DESC", r.id);
  return {
    id: r.id,
    trigger: r.trigger,
    status: r.status,
    model: r.model,
    person: r.person,
    version: Number(r.agent_version),
    startedAt: Number(r.started_at),
    finishedAt: r.finished_at === null ? null : Number(r.finished_at),
    tokensIn: Number(r.tokens_in),
    tokensOut: Number(r.tokens_out),
    error: r.error,
    request: messages.find((m) => m.role === "user")?.content ?? null,
    answer: messages.find((m) => m.role === "assistant")?.content ?? null,
    steps: shown,
    suggestions: (await runsOf([r.id]))[r.id]?.suggestions ?? [],
  };
}
