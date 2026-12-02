// Agents (openspec add-agents): an AI assistant kept as a page of kind
// "agent". The page carries title, icon, tree position, sharing and trash;
// the setup lives in the agents table next to it (design §1).
//
// Editing needs edit access to the page. Every save keeps a version. A save
// made with an API token (MCP, scripts) is always a draft and only a browser
// session can activate an agent (design §10, as skills do): a model that read
// injected text cannot put new instructions in front of other people.
import { z } from "zod";
import { all, one, run } from "../db";
import { auditAsync } from "../audit";
import { HttpError } from "../auth";
import { pageRole, requirePage } from "../permissions";
import { personGroupKeys } from "../person-groups";
import type { Identity, Page } from "../types";
import {
  DEFAULT_TOOL_MODES,
  DEFAULT_TRIGGERS,
  READ_GROUPS,
  STEP_LIMITS,
  TOOL_GROUPS,
  type Agent,
  type AgentAccess,
  type AgentContext,
  type AgentStatus,
  type AgentTriggers,
  type ToolModes,
} from "./types";

export const AGENT_NAME_MAX = 120;
export const AGENT_DESCRIPTION_MAX = 500;
export const AGENT_INSTRUCTIONS_MAX = 20_000;
export const AGENT_ACCESS_MAX = 200;
export const AGENT_CONTEXT_MAX = 200;
// Old handles stay reserved for the agent that had them this long.
export const HANDLE_RESERVED_MS = 90 * 24 * 3600_000;
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])$/;

type AgentRow = {
  page_id: string;
  workspace_id: string;
  handle: string;
  description: string;
  instructions: string;
  context: string;
  model: string | null;
  step_limit: number;
  tools: string;
  triggers: string;
  access: string;
  status: AgentStatus;
  owner_id: string | null;
  version: number;
  updated_at: number;
  updated_by: string | null;
  updated_via: "browser" | "token";
};

const viaToken = (user: Identity) => !!user.apiScope;
const parse = <T>(text: string, fallback: T): T => {
  try {
    return { ...fallback, ...(JSON.parse(text) as T) };
  } catch {
    return fallback;
  }
};

function toAgent(row: AgentRow, page: Pick<Page, "title" | "space_id">): Agent {
  return {
    pageId: row.page_id,
    workspaceId: row.workspace_id,
    spaceId: page.space_id as string,
    name: page.title,
    handle: row.handle,
    description: row.description,
    instructions: row.instructions,
    context: parse<AgentContext>(row.context, { mode: "space", pageIds: [], spaceIds: [] }),
    model: row.model,
    stepLimit: row.step_limit,
    tools: parse<ToolModes>(row.tools, DEFAULT_TOOL_MODES),
    triggers: parse<AgentTriggers>(row.triggers, DEFAULT_TRIGGERS),
    access: parse<AgentAccess>(row.access, { mode: "readers", keys: [] }),
    status: row.status,
    ownerId: row.owner_id,
    version: row.version,
    updatedAt: Number(row.updated_at),
    updatedBy: row.updated_by,
    updatedVia: row.updated_via,
  };
}

export async function loadAgent(pageId: string): Promise<Agent | undefined> {
  const row = await one<AgentRow & { title: string; space_id: string }>(
    "SELECT a.*,p.title,p.space_id FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.page_id=?",
    pageId,
  );
  return row ? toAgent(row, row) : undefined;
}

// An agent page for `user`: readable, and editable for `write`.
export async function requireAgent(user: Identity, pageId: string, write = false, allowDeleted = false): Promise<{ page: Page; agent: Agent }> {
  const page = await requirePage(user, z.uuid().parse(pageId), write, allowDeleted);
  if (page.kind !== "agent") throw new HttpError(404, "Agent nicht gefunden.");
  const agent = await loadAgent(page.id);
  if (!agent) throw new HttpError(404, "Agent nicht gefunden.");
  return { page, agent };
}

// ---- Handles ----

export function handleFrom(name: string) {
  const base = name
    .replace(/ß/g, "ss")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return base.length >= 2 ? base : `agent${base ? `-${base}` : ""}`;
}

// Why a handle cannot be used by `pageId`: taken by another agent, or held
// by one that had it until recently. Undefined when free.
async function handleConflict(workspaceId: string, handle: string, pageId: string): Promise<string | undefined> {
  const taken = await one<{ title: string }>(
    "SELECT p.title FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.workspace_id=? AND a.handle=? AND a.page_id<>?",
    workspaceId,
    handle,
    pageId,
  );
  if (taken) return `Der Handle @${handle} gehört schon dem Agenten „${taken.title}“.`;
  const held = await one<{ title: string }>(
    "SELECT p.title FROM agent_handle_history h JOIN pages p ON p.id=h.page_id WHERE h.workspace_id=? AND h.handle=? AND h.page_id<>? AND h.released_at>?",
    workspaceId,
    handle,
    pageId,
    Date.now() - HANDLE_RESERVED_MS,
  );
  if (held) return `Der Handle @${handle} wurde bis vor Kurzem vom Agenten „${held.title}“ verwendet.`;
  return undefined;
}

async function freeHandle(workspaceId: string, name: string, pageId: string) {
  const base = handleFrom(name);
  for (let n = 1; n < 1000; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const handle = `${base.slice(0, 40 - suffix.length).replace(/-+$/g, "")}${suffix}`;
    if (!(await handleConflict(workspaceId, handle, pageId))) return handle;
  }
  return `agent-${pageId.slice(0, 8)}`;
}

// ---- Versions ----

type Snapshot = Omit<Agent, "pageId" | "workspaceId" | "spaceId" | "version" | "updatedAt" | "updatedBy" | "updatedVia" | "ownerId">;
const snapshotOf = (a: Agent | Snapshot): Snapshot => ({
  name: a.name,
  handle: a.handle,
  description: a.description,
  instructions: a.instructions,
  context: a.context,
  model: a.model,
  stepLimit: a.stepLimit,
  tools: a.tools,
  triggers: a.triggers,
  access: a.access,
  status: a.status,
});
async function keepVersion(pageId: string, version: number, snap: Snapshot, userId: string | null, via: "browser" | "token") {
  await run(
    "INSERT INTO agent_versions(page_id,version,snapshot,saved_by,saved_via,saved_at) VALUES(?,?,?,?,?,?) ON CONFLICT(page_id,version) DO NOTHING",
    pageId,
    version,
    JSON.stringify(snap),
    userId,
    via,
    Date.now(),
  );
}

// The row of a new agent page (lib/seed.ts createPage): a draft owned by its
// creator, the whole space as context, the default modes, chat only.
export async function createAgentRecord(pageId: string, workspaceId: string, userId: string | null, name: string, via: "browser" | "token" = "browser") {
  const now = Date.now();
  const handle = await freeHandle(workspaceId, name, pageId);
  await run(
    "INSERT INTO agents(page_id,workspace_id,handle,tools,triggers,status,owner_id,version,created_at,updated_at,updated_by,updated_via) VALUES(?,?,?,?,?,'draft',?,1,?,?,?,?) ON CONFLICT(page_id) DO NOTHING",
    pageId,
    workspaceId,
    handle,
    JSON.stringify(DEFAULT_TOOL_MODES),
    JSON.stringify(DEFAULT_TRIGGERS),
    userId,
    now,
    now,
    userId,
    via,
  );
  const agent = await loadAgent(pageId);
  if (agent) await keepVersion(pageId, 1, snapshotOf(agent), userId, via);
}

// A copy of an agent (page duplicate): the same setup, no conversations or
// runs, a draft with a handle of its own, owned by whoever copied it.
export async function copyAgentRecord(fromPageId: string, toPageId: string, userId: string) {
  const source = await loadAgent(fromPageId);
  const target = await one<{ workspace_id: string; title: string }>("SELECT workspace_id,title FROM pages WHERE id=?", toPageId);
  if (!source || !target) return;
  // createPage made a default setup for the copy: replaced by the source's.
  await run("DELETE FROM agent_versions WHERE page_id=?", toPageId);
  await run("DELETE FROM agents WHERE page_id=?", toPageId);
  const now = Date.now();
  const handle = await freeHandle(target.workspace_id, source.handle, toPageId);
  await run(
    "INSERT INTO agents(page_id,workspace_id,handle,description,instructions,context,model,step_limit,tools,triggers,access,status,owner_id,version,created_at,updated_at,updated_by,updated_via) VALUES(?,?,?,?,?,?,?,?,?,?,?,'draft',?,1,?,?,?,'browser') ON CONFLICT(page_id) DO NOTHING",
    toPageId,
    target.workspace_id,
    handle,
    source.description,
    source.instructions,
    JSON.stringify(target.workspace_id === source.workspaceId ? source.context : { mode: "space", pageIds: [], spaceIds: [] }),
    source.model,
    source.stepLimit,
    JSON.stringify(source.tools),
    JSON.stringify(source.triggers),
    JSON.stringify(target.workspace_id === source.workspaceId ? source.access : { mode: "readers", keys: [] }),
    userId,
    now,
    now,
    userId,
  );
  const copy = await loadAgent(toPageId);
  if (copy) await keepVersion(toPageId, 1, snapshotOf(copy), userId, "browser");
}

// ---- Saving ----

const modeSchema = z.enum(["off", "ask", "allowed"]);
export const agentInput = z.object({
  pageId: z.uuid(),
  name: z.string().trim().min(1).max(AGENT_NAME_MAX).optional(),
  handle: z
    .string()
    .trim()
    .transform((h) => h.replace(/^@/, "").toLowerCase())
    .refine((h) => HANDLE.test(h), "Ein Handle hat 2–40 Zeichen: Kleinbuchstaben, Ziffern und Bindestriche.")
    .optional(),
  description: z.string().max(AGENT_DESCRIPTION_MAX).optional(),
  instructions: z.string().max(AGENT_INSTRUCTIONS_MAX).optional(),
  context: z
    .object({
      mode: z.enum(["space", "pages", "spaces"]),
      pageIds: z.array(z.uuid()).max(AGENT_CONTEXT_MAX).default([]),
      spaceIds: z.array(z.uuid()).max(AGENT_CONTEXT_MAX).default([]),
    })
    .optional(),
  model: z.string().trim().max(200).nullable().optional(),
  stepLimit: z
    .number()
    .int()
    .refine((n) => (STEP_LIMITS as readonly number[]).includes(n), "Das Schrittlimit ist 5, 10 oder 25.")
    .optional(),
  tools: z.partialRecord(z.enum(TOOL_GROUPS), modeSchema).optional(),
  triggers: z
    .object({
      chat: z.boolean().optional(),
      mention: z.boolean().optional(),
      schedule: z.object({ cron: z.string().max(100), tz: z.string().max(100), task: z.string().max(4000) }).nullable().optional(),
      workflow: z.boolean().optional(),
      mcp: z.boolean().optional(),
    })
    .optional(),
  access: z
    .object({ mode: z.enum(["readers", "editors", "selected"]), keys: z.array(z.string().min(1).max(300)).max(AGENT_ACCESS_MAX).default([]) })
    .optional(),
  // The version the editor started from: a save over a newer one is refused.
  baseVersion: z.number().int().min(1).optional(),
});
export type AgentInput = z.input<typeof agentInput>;

function requireWriter(user: Identity) {
  if (user.demo) throw new HttpError(403, "In der Demo nicht verfügbar. Registriere dich, um das zu nutzen.");
  if (user.apiScope === "read") throw new HttpError(403, "Dieses API-Token darf nur lesen.");
}

// The context stays inside the agent's workspace (agent-pages: Context scope).
async function checkContext(context: AgentContext, workspaceId: string) {
  const pageIds = [...new Set(context.pageIds)];
  const spaceIds = [...new Set(context.spaceIds)];
  for (const pid of pageIds) {
    const p = await one<{ workspace_id: string }>("SELECT workspace_id FROM pages WHERE id=?", pid);
    if (!p || p.workspace_id !== workspaceId) throw new HttpError(400, "Der Kontext eines Agenten muss in seinem Arbeitsbereich liegen.");
  }
  for (const sid of spaceIds) {
    const s = await one<{ workspace_id: string }>("SELECT workspace_id FROM spaces WHERE id=?", sid);
    if (!s || s.workspace_id !== workspaceId) throw new HttpError(400, "Der Kontext eines Agenten muss in seinem Arbeitsbereich liegen.");
  }
  if (context.mode === "pages" && !pageIds.length) throw new HttpError(400, "Wähle mindestens eine Seite für den Kontext.");
  return {
    mode: context.mode,
    pageIds: context.mode === "pages" ? pageIds : [],
    spaceIds: context.mode === "spaces" ? spaceIds : [],
  };
}

function checkTools(tools: ToolModes) {
  for (const g of READ_GROUPS) if (tools[g] === "ask") throw new HttpError(400, "Lese-Werkzeuge sind nur aus oder erlaubt.");
  return tools;
}

// Writes the setup as a new version. `status` follows the rules: a token
// save is always a draft; activating needs a browser session.
async function store(user: Identity, page: Page, before: Agent, next: Snapshot, action: string) {
  const via = viaToken(user) ? "token" : "browser";
  if (via === "token") next.status = "draft";
  if (next.handle !== before.handle) {
    const conflict = await handleConflict(before.workspaceId, next.handle, page.id);
    if (conflict) throw new HttpError(409, conflict);
  }
  const version = before.version + 1;
  const now = Date.now();
  if (next.handle !== before.handle) {
    await run(
      "INSERT INTO agent_handle_history(workspace_id,handle,page_id,released_at) VALUES(?,?,?,?) ON CONFLICT(workspace_id,handle) DO UPDATE SET page_id=excluded.page_id,released_at=excluded.released_at",
      before.workspaceId,
      before.handle,
      page.id,
      now,
    );
    // Taking back one's own old handle ends its reservation.
    await run("DELETE FROM agent_handle_history WHERE workspace_id=? AND handle=? AND page_id=?", before.workspaceId, next.handle, page.id);
  }
  await run(
    "UPDATE agents SET handle=?,description=?,instructions=?,context=?,model=?,step_limit=?,tools=?,triggers=?,access=?,status=?,version=?,updated_at=?,updated_by=?,updated_via=? WHERE page_id=?",
    next.handle,
    next.description,
    next.instructions,
    JSON.stringify(next.context),
    next.model,
    next.stepLimit,
    JSON.stringify(next.tools),
    JSON.stringify(next.triggers),
    JSON.stringify(next.access),
    next.status,
    version,
    now,
    user.id,
    via,
    page.id,
  );
  if (next.name !== before.name) await run("UPDATE pages SET title=?,updated_at=CURRENT_TIMESTAMP WHERE id=?", next.name, page.id);
  await keepVersion(page.id, version, next, user.id, via);
  await auditAsync(user.id, action, page.id, `@${next.handle} v${version} (${next.status}${via === "token" ? ", via API token" : ""})`);
  return { pageId: page.id, version, status: next.status, handle: next.handle };
}

export async function updateAgent(user: Identity, raw: unknown) {
  requireWriter(user);
  const input = agentInput.parse(raw);
  const { page, agent } = await requireAgent(user, input.pageId, true);
  if (input.baseVersion !== undefined && input.baseVersion !== agent.version)
    throw new HttpError(409, "Der Agent wurde inzwischen geändert. Lade ihn neu.");
  const next: Snapshot = {
    ...snapshotOf(agent),
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.handle !== undefined ? { handle: input.handle } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
    ...(input.model !== undefined ? { model: input.model || null } : {}),
    ...(input.stepLimit !== undefined ? { stepLimit: input.stepLimit } : {}),
  };
  if (input.context) next.context = await checkContext(input.context, agent.workspaceId);
  if (input.tools) next.tools = checkTools({ ...agent.tools, ...input.tools });
  if (input.triggers) next.triggers = { ...agent.triggers, ...input.triggers };
  if (input.access) next.access = { mode: input.access.mode, keys: input.access.mode === "selected" ? [...new Set(input.access.keys)] : [] };
  return await store(user, page, agent, next, "agent.update");
}

const pageOnly = z.object({ pageId: z.uuid() });

export async function activateAgent(user: Identity, raw: unknown) {
  requireWriter(user);
  // Design §10: only a person signed in with a browser activates.
  if (viaToken(user)) throw new HttpError(403, "Einen Agenten aktiviert nur eine Person im Browser.");
  const { pageId } = pageOnly.parse(raw);
  const { page, agent } = await requireAgent(user, pageId, true);
  return await store(user, page, agent, { ...snapshotOf(agent), status: "active" }, "agent.activate");
}

export async function pauseAgent(user: Identity, raw: unknown) {
  requireWriter(user);
  const { pageId } = pageOnly.parse(raw);
  const { page, agent } = await requireAgent(user, pageId, true);
  return await store(user, page, agent, { ...snapshotOf(agent), status: "paused" }, "agent.pause");
}

// An earlier version back, saved as a new one; its context is checked again.
export async function restoreAgentVersion(user: Identity, raw: unknown) {
  requireWriter(user);
  const { pageId, version } = z.object({ pageId: z.uuid(), version: z.number().int().min(1) }).parse(raw);
  const { page, agent } = await requireAgent(user, pageId, true);
  const stored = await one<{ snapshot: string }>("SELECT snapshot FROM agent_versions WHERE page_id=? AND version=?", page.id, version);
  if (!stored) throw new HttpError(404, "Diese Version gibt es nicht mehr.");
  const snap = JSON.parse(stored.snapshot) as Snapshot;
  // Restoring never activates: an active agent stays active, others keep theirs.
  const next: Snapshot = { ...snapshotOf(agent), ...snap, status: agent.status === "active" && snap.status !== "active" ? snap.status : agent.status };
  next.context = await checkContext(next.context, agent.workspaceId);
  return await store(user, page, agent, next, "agent.restore");
}

export async function agentVersions(user: Identity, pageId: string) {
  const { page } = await requireAgent(user, pageId);
  return await all<{ version: number; saved_by: string | null; saved_via: string; saved_at: number; snapshot: string }>(
    "SELECT version,saved_by,saved_via,saved_at,snapshot FROM agent_versions WHERE page_id=? ORDER BY version DESC LIMIT 200",
    page.id,
  );
}

// ---- Who may use an agent ----

// Whether `user` may talk to the agent (agent-pages: Who may use an agent;
// Drafts and activation): its page readable, the access mode, and – unless
// active – being an editor of it.
export async function mayUseAgent(user: Identity, page: Page, agent: Agent): Promise<{ ok: true; editor: boolean } | { ok: false; reason: string }> {
  if (page.deleted_at) return { ok: false, reason: "Dieser Agent liegt im Papierkorb." };
  const role = await pageRole(user, page);
  if (!role) return { ok: false, reason: "Keine Berechtigung für diese Seite." };
  const editor = role === "owner" || role === "editor";
  if (agent.status !== "active" && !editor) return { ok: false, reason: "Dieser Agent ist nicht aktiv." };
  if (agent.access.mode === "editors" && !editor) return { ok: false, reason: "Diesen Agenten dürfen nur Bearbeiter des Bereichs nutzen." };
  if (agent.access.mode === "selected" && !editor) {
    const keys = new Set([`user:${user.id}`, ...(await personGroupKeys(user.id))]);
    if (!agent.access.keys.some((k) => keys.has(k))) return { ok: false, reason: "Diesen Agenten dürfen nur ausgewählte Personen nutzen." };
  }
  return { ok: true, editor };
}

// What an agent page carries when it opens (lib/api.ts pageData): the setup,
// whether this person may use it and edit it, and whether agents are off.
export async function agentView(user: Identity, page: Page) {
  const agent = await loadAgent(page.id);
  if (!agent) return null;
  const { moduleOff } = await import("../instance-modules");
  const off = await moduleOff("agents");
  const use = await mayUseAgent(user, page, agent);
  const role = await pageRole(user, page);
  const editable = role === "owner" || role === "editor";
  const views = await import("./views");
  const owner = agent.ownerId ? await one<{ name: string }>("SELECT name FROM users WHERE id=?", agent.ownerId) : undefined;
  return {
    ...agent,
    editable,
    usable: use.ok && !off,
    unusableReason: use.ok ? (off ? "Agenten sind auf dieser Instanz ausgeschaltet." : null) : use.reason,
    modulesOff: off,
    ownerName: owner?.name ?? null,
    // Who may use it, by name, for the note of people outside the list.
    accessNames: agent.access.mode === "selected" ? await views.agentAccessNames(agent.access.keys) : [],
    // Runs of the last 30 days (the Activity tab's count), for editors.
    runCount: editable ? await views.agentRunCount(page.id) : 0,
  };
}
