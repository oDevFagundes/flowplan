// Agents (openspec add-agents): an AI assistant kept as a page of kind
// "agent". The page carries title, icon, tree position, sharing and trash;
// the setup lives in the agents table next to it (design §1).
//
// Editing needs edit access to the page. Every save keeps a version. A save
// made with an API token (MCP, scripts) is always a draft and only a browser
// session can activate an agent (design §10, as skills do): a model that read
// injected text cannot put new instructions in front of other people.
import { z } from "zod";
import { scheduleProblem } from "./schedule";
import { all, one, run } from "../db";
import { auditAsync } from "../audit";
import { HttpError } from "../auth";
import { isGuest, memberRole, pageRole, requirePage, spaceRole } from "../permissions";
import { personGroupKeys } from "../person-groups";
import type { Identity, Page, Space } from "../types";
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
import { HANDLE_TOO_SHORT, handleFrom, handleTaken, handleTooShort } from "./handle";

export { handleFrom } from "./handle";

export const AGENT_NAME_MAX = 120;
export const AGENT_DESCRIPTION_MAX = 500;
export const AGENT_INSTRUCTIONS_MAX = 20_000;
export const AGENT_ACCESS_MAX = 200;
export const AGENT_CONTEXT_MAX = 200;
// Old handles stay reserved for the agent that had them this long.
export const HANDLE_RESERVED_MS = 90 * 24 * 3600_000;
// A handle held for less than this is not reserved when it changes: a
// quick correction of a name reserves nothing (design §15).
export const HANDLE_SETTLED_MS = 10 * 60_000;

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

// Why a handle cannot be used by `pageId`: taken by another agent, or held
// by one that had it until recently. Undefined when free.
async function handleConflict(workspaceId: string, handle: string, pageId: string): Promise<string | undefined> {
  const taken = await one<{ title: string }>(
    "SELECT p.title FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.workspace_id=? AND a.handle=? AND a.page_id<>?",
    workspaceId,
    handle,
    pageId,
  );
  if (taken) return handleTaken(handle);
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

// The handle of `name` for the agent `pageId`, refused when too short,
// taken or reserved for another agent (no numbering: a rename is refused).
export async function handleForName(workspaceId: string, name: string, pageId: string | null) {
  if ([...name].length > AGENT_NAME_MAX) throw new HttpError(400, `Der Name eines Agenten hat höchstens ${AGENT_NAME_MAX} Zeichen.`);
  const handle = handleFrom(name);
  if (handleTooShort(handle)) throw new HttpError(400, HANDLE_TOO_SHORT);
  const conflict = await handleConflict(workspaceId, handle, pageId ?? "");
  if (conflict) throw new HttpError(409, conflict);
  return handle;
}

// A name and handle for a new agent whose name nobody typed (the default
// name, a duplicate, an import): when the handle is taken, name and handle
// both get the next free number ("Neuer Agent 2", @neuer-agent-2), so they
// still match.
async function numberedName(workspaceId: string, name: string, pageId: string) {
  const base = handleTooShort(handleFrom(name)) ? `Agent ${name}`.trim() : name;
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? base : `${base} ${n}`;
    const handle = handleFrom(candidate);
    if (!(await handleConflict(workspaceId, handle, pageId))) return { name: candidate, handle };
  }
  throw new HttpError(409, handleTaken(handleFrom(base)));
}

// What a typed handle means in a workspace: an agent's current handle, or
// an old one still reserved for it ("renamed to @new", agent-pages:
// Changing the handle). The mention list (task 9.4) reads it; undefined
// when no agent has or had it.
export async function resolveAgentHandle(
  workspaceId: string,
  typed: string,
): Promise<{ pageId: string; handle: string; renamedFrom?: string } | undefined> {
  const handle = typed.replace(/^@/, "").toLowerCase();
  const current = await one<{ page_id: string }>(
    "SELECT a.page_id FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.workspace_id=? AND a.handle=? AND p.deleted_at IS NULL",
    workspaceId,
    handle,
  );
  if (current) return { pageId: current.page_id, handle };
  const old = await one<{ page_id: string; handle: string }>(
    "SELECT a.page_id,a.handle FROM agent_handle_history h JOIN agents a ON a.page_id=h.page_id JOIN pages p ON p.id=h.page_id WHERE h.workspace_id=? AND h.handle=? AND h.released_at>? AND p.deleted_at IS NULL",
    workspaceId,
    handle,
    Date.now() - HANDLE_RESERVED_MS,
  );
  return old ? { pageId: old.page_id, handle: old.handle, renamedFrom: handle } : undefined;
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
// creator, the whole space as context, the default modes, chat only. A name
// typed by a person is checked before (page.create, handleForName); here a
// taken handle numbers name and handle.
export async function createAgentRecord(pageId: string, workspaceId: string, userId: string | null, name: string, via: "browser" | "token" = "browser") {
  const now = Date.now();
  const named = await numberedName(workspaceId, name, pageId);
  const handle = named.handle;
  if (named.name !== name) await run("UPDATE pages SET title=? WHERE id=?", named.name, pageId);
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
  // createPage made a default setup for the copy, with a handle made from
  // its title (numbered with it when taken): kept, the rest replaced by the
  // source's.
  const made = await one<{ handle: string }>("SELECT handle FROM agents WHERE page_id=?", toPageId);
  let handle = made?.handle;
  if (!handle) {
    const named = await numberedName(target.workspace_id, target.title, toPageId);
    handle = named.handle;
    if (named.name !== target.title) await run("UPDATE pages SET title=? WHERE id=?", named.name, toPageId);
  }
  await run("DELETE FROM agent_versions WHERE page_id=?", toPageId);
  await run("DELETE FROM agents WHERE page_id=?", toPageId);
  const now = Date.now();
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
  // The handle is made from the name (design §15): not an input. Like
  // other unknown fields of a command, a `handle` sent is ignored.
  name: z.string().trim().min(1).max(AGENT_NAME_MAX).optional(),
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

// When the agent took its current handle: the oldest version of the latest
// run of versions with it (no column of its own). Undefined when that run
// reaches past the versions read, i.e. held long.
async function handleHeldSince(pageId: string, handle: string): Promise<number | undefined> {
  const versions = await all<{ saved_at: number; snapshot: string }>(
    "SELECT saved_at,snapshot FROM agent_versions WHERE page_id=? ORDER BY version DESC LIMIT 100",
    pageId,
  );
  let since: number | undefined;
  for (const v of versions) {
    let held: string | undefined;
    try {
      held = (JSON.parse(v.snapshot) as { handle?: string }).handle;
    } catch {
      held = undefined;
    }
    if (held !== handle) return since;
    since = Number(v.saved_at);
  }
  return versions.length < 100 ? since : undefined;
}

// Writes the setup as a new version. `status` follows the rules: a token
// save is always a draft (unless `keepStatus`: a rename through the page
// title changes no instructions); activating needs a browser session.
// The handle follows the name (design §15): a new name gives a new handle,
// refused when too short or taken. The old handle stays reserved for 90
// days when the agent was active or paused and held it 10 minutes or more.
async function store(user: Identity, page: Page, before: Agent, next: Snapshot, action: string, keepStatus = false) {
  const via = viaToken(user) ? "token" : "browser";
  if (via === "token" && !keepStatus) next.status = "draft";
  next.handle = next.name !== before.name ? await handleForName(before.workspaceId, next.name, page.id) : before.handle;
  const version = before.version + 1;
  const now = Date.now();
  if (next.handle !== before.handle) {
    // Only an agent that was activated (now, or in any version: a token
    // save or a restore can make it a draft again) was offered for
    // mentions and over MCP; a draft never activated reserves nothing.
    const activated = before.status !== "draft" || !!(await one("SELECT 1 FROM agent_versions WHERE page_id=? AND snapshot LIKE ?", page.id, '%"status":"active"%'));
    const since = activated ? await handleHeldSince(page.id, before.handle) : now;
    if (since === undefined || now - since >= HANDLE_SETTLED_MS)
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

// Every other write of an agent page's title (page.update in lib/api.ts:
// page header, page tree, REST, MCP update_page) goes through here, so
// the handle follows the name as with a Setup save. Keeps the status.
export async function renameAgent(user: Identity, page: Page, name: string) {
  const before = await loadAgent(page.id);
  if (!before) throw new HttpError(404, "Agent nicht gefunden.");
  if (name === before.name) return { pageId: page.id, version: before.version, status: before.status, handle: before.handle };
  if (!name.trim()) throw new HttpError(400, "Ein Agent braucht einen Namen.");
  return await store(user, page, before, { ...snapshotOf(before), name }, "agent.rename", true);
}

// A name typed for a new agent (page.create): refused when its handle is
// too short or taken, like a rename.
export async function checkNewAgentName(workspaceId: string, name: string) {
  await handleForName(workspaceId, name, null);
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
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
    ...(input.model !== undefined ? { model: input.model || null } : {}),
    ...(input.stepLimit !== undefined ? { stepLimit: input.stepLimit } : {}),
  };
  if (input.context) next.context = await checkContext(input.context, agent.workspaceId);
  if (input.tools) next.tools = checkTools({ ...agent.tools, ...input.tools });
  if (input.triggers) {
    next.triggers = { ...agent.triggers, ...input.triggers };
    if (input.triggers.schedule) {
      const schedule = { cron: input.triggers.schedule.cron.trim().replace(/\s+/g, " "), tz: input.triggers.schedule.tz.trim(), task: input.triggers.schedule.task.trim() };
      const problem = scheduleProblem(schedule);
      if (problem) throw new HttpError(400, problem);
      next.triggers.schedule = schedule;
    }
  }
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
  // A schedule runs as the owner: when the owner lost access (the agent
  // was paused for that), the person activating it becomes its owner.
  if (agent.ownerId !== user.id && (await ownerProblem(agent, page)).problem) await run("UPDATE agents SET owner_id=? WHERE page_id=?", user.id, page.id);
  return await store(user, page, agent, { ...snapshotOf(agent), status: "active" }, "agent.activate");
}

export async function pauseAgent(user: Identity, raw: unknown) {
  requireWriter(user);
  const { pageId } = pageOnly.parse(raw);
  const { page, agent } = await requireAgent(user, pageId, true);
  return await store(user, page, agent, { ...snapshotOf(agent), status: "paused" }, "agent.pause");
}

// Whether the agent's owner may still run its schedule (spec agent-triggers
// "Owner lost access"): loaded fresh through the workflow runner's rules
// (lib/workflows/runner.ts: no session, no admin rights, no demo), a full
// member of the workspace and editor or owner of the agent's space and
// page. The reason in both languages when not.
export type OwnerProblem = { de: string; en: string };
export async function ownerProblem(agent: Agent, page: Page): Promise<{ owner: Identity | null; problem: OwnerProblem | null }> {
  const { runnerIdentity } = await import("../workflows/runner");
  const owner = await runnerIdentity(agent.ownerId);
  if (!owner) return { owner, problem: { de: "Die Besitzerin oder den Besitzer gibt es nicht mehr, oder das Konto ist deaktiviert.", en: "its owner no longer exists or their account is disabled." } };
  const lost = { de: `${owner.name} hat keine Bearbeitungsrechte im Bereich mehr.`, en: `its owner ${owner.name} no longer has edit access to the space.` };
  if (!(await memberRole(owner, page.workspace_id)) || (await isGuest(owner, page.workspace_id))) return { owner, problem: lost };
  const space = await one<Space>("SELECT * FROM spaces WHERE id=?", page.space_id);
  const inSpace = space ? await spaceRole(owner, space) : null;
  const onPage = await pageRole(owner, page);
  const edits = (r: string | null) => r === "editor" || r === "owner";
  if (!edits(inSpace) || !edits(onPage)) return { owner, problem: lost };
  return { owner, problem: null };
}

// Paused without a person (a schedule whose owner lost access, spec
// agent-triggers "Owner lost access"): a new version saved by nobody, so
// Setup's history shows when it happened. false when it was not active.
export async function pauseAgentUnattended(pageId: string, reason: string) {
  const agent = await loadAgent(pageId);
  if (!agent || agent.status !== "active") return false;
  const version = agent.version + 1;
  const changed = await run("UPDATE agents SET status='paused',version=?,updated_at=?,updated_by=NULL WHERE page_id=? AND status='active' AND version=?", version, Date.now(), pageId, agent.version);
  if (!changed.changes) return false;
  await keepVersion(pageId, version, { ...snapshotOf(agent), status: "paused" }, null, "browser");
  await auditAsync("system", "agent.pause", pageId, `@${agent.handle} v${version} (paused: ${reason})`.slice(0, 500));
  return true;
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
