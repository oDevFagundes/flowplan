// Skills: instructions for AI assistants, kept and shared in Flowplan.
// Workspace owners write a skill once – a slash name, a description, a
// Markdown body with {{argument}} placeholders – choose the workspaces it is
// offered in and, if not everyone there, the people and groups who may use
// it. AI clients get the skills a person may use as MCP prompts (in Claude
// Code: /mcp__flowplan__<name>) and through the tools list_skills and
// get_skill (lib/mcp.ts).
//
// A skill's text reaches other people's AI assistants as their own
// instruction. That is the point of it – and why only owners of every
// workspace a skill is offered in (and administrators) may change it, why
// every save keeps a version and lands in the audit log – and why a save
// with an API token (MCP, scripts) is always a draft: an AI client must not
// put instructions in front of other people on its own (a prompt injection
// in a page it read). An owner activates it in the browser.
//
//   skills            name, title, description, body, arguments, status
//   skill_workspaces  where it is offered
//   skill_access      "user:<id>" or a group key (lib/group-keys.ts);
//                     none: everyone in those workspaces
//   skill_versions    a snapshot per save, with its source (browser, token)
import { z } from "zod";
import { all, id, one, run } from "./db";
import { auditAsync } from "./audit";
import { HttpError } from "./auth";
import { memberRole } from "./permissions";
import { personGroupKeys } from "./person-groups";
import { directoryKey, directoryName, isDirectoryKey, MAX_DIRECTORY_NAME, type GroupChoice } from "./group-keys";
import type { Identity } from "./types";

import { fillSkill, missingArguments, SKILL_ARGUMENT, SKILL_ARGUMENTS_MAX, SKILL_BODY_MAX, SKILL_DESCRIPTION_MAX, SKILL_NAME, type SkillArgument } from "./skill-render";
export const SKILL_ACCESS_MAX = 200;
// Skills offered in one workspace, so a list stays readable in a slash menu.
export const SKILLS_PER_WORKSPACE = 200;
const VERSIONS_KEPT = 50;

export type { SkillArgument } from "./skill-render";
export type SkillStatus = "draft" | "active";
export type SkillSource = "browser" | "token";
// A request with an API token – personal token or Keycloak MCP token.
const viaToken = (user: Identity) => !!user.apiScope;
type SkillRow = {
  id: string;
  name: string;
  title: string;
  description: string;
  body: string;
  arguments: string;
  status: SkillStatus;
  version: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: number;
  updated_at: number;
  last_used_at: number | null;
  uses: number;
};
export type Skill = Omit<SkillRow, "arguments"> & { arguments: SkillArgument[]; workspaces: string[]; access: string[] };

const argumentSchema = z.object({
  name: z.string().regex(SKILL_ARGUMENT, "Argumente: Kleinbuchstaben, Ziffern und _, mit einem Buchstaben vorn."),
  description: z.string().max(200).default(""),
  required: z.boolean().default(false),
});
const principal = z
  .string()
  .max(MAX_DIRECTORY_NAME + 10)
  .refine((p) => p.startsWith("user:") || isDirectoryKey(p) || z.uuid().safeParse(p).success, "Unbekannte Person oder Gruppe.");
export const skillInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().regex(SKILL_NAME, "Der Name eines Skills: Kleinbuchstaben, Ziffern und Bindestriche, höchstens 64 Zeichen."),
  title: z.string().trim().max(120).default(""),
  description: z.string().trim().max(SKILL_DESCRIPTION_MAX).default(""),
  body: z.string().max(SKILL_BODY_MAX),
  arguments: z.array(argumentSchema).max(SKILL_ARGUMENTS_MAX).default([]),
  status: z.enum(["draft", "active"]).default("draft"),
  workspaceIds: z.array(z.uuid()).min(1, "Wähle mindestens einen Arbeitsbereich.").max(50),
  access: z.array(principal).max(SKILL_ACCESS_MAX).default([]),
});
export type SkillInput = z.input<typeof skillInput>;

const parseArguments = (json: string): SkillArgument[] => {
  try {
    const list = z.array(argumentSchema).safeParse(JSON.parse(json));
    return list.success ? list.data : [];
  } catch {
    return [];
  }
};

async function loadSkills(rows: SkillRow[]): Promise<Skill[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => "?").join(",");
  const places = await all<{ skill_id: string; workspace_id: string }>(`SELECT skill_id,workspace_id FROM skill_workspaces WHERE skill_id IN (${marks})`, ...ids);
  const access = await all<{ skill_id: string; principal: string }>(`SELECT skill_id,principal FROM skill_access WHERE skill_id IN (${marks}) ORDER BY principal`, ...ids);
  return rows.map((r) => ({
    ...r,
    version: Number(r.version),
    uses: Number(r.uses),
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
    last_used_at: r.last_used_at === null ? null : Number(r.last_used_at),
    arguments: parseArguments(r.arguments),
    workspaces: places.filter((p) => p.skill_id === r.id).map((p) => p.workspace_id),
    access: access.filter((a) => a.skill_id === r.id).map((a) => a.principal),
  }));
}
export async function skillById(skillId: string): Promise<Skill | undefined> {
  const row = await one<SkillRow>("SELECT * FROM skills WHERE id=?", skillId);
  return row ? (await loadSkills([row]))[0] : undefined;
}

// ---- Who may do what ----

// Full members only: guests act on what is shared with them, nothing
// workspace-wide.
async function fullMember(user: Identity, workspaceId: string) {
  if (!(await memberRole(user, workspaceId))) return false;
  return !(await one("SELECT 1 FROM workspace_guests WHERE workspace_id=? AND user_id=?", workspaceId, user.id));
}
// Changing a skill: administrators; else an owner of every workspace it is
// offered in – an owner of one must not change what reaches the people of
// another. A skill left without workspaces (they were deleted) stays its
// author's.
export async function mayManageSkill(user: Identity, skill: Pick<Skill, "workspaces" | "created_by">) {
  if (user.isAdmin) return true;
  if (!skill.workspaces.length) return skill.created_by === user.id;
  for (const w of skill.workspaces) if ((await memberRole(user, w)) !== "owner") return false;
  return true;
}
function requireWriter(user: Identity) {
  if (user.demo) throw new HttpError(403, "In der Demo nicht verfügbar. Registriere dich, um das zu nutzen.");
  if (user.apiScope === "read") throw new HttpError(403, "Dieses API-Token darf nur lesen.");
}
// Whether a person may use a skill: active, offered in a workspace they are
// a full member of, and – with an access list – named there themselves or
// through one of their groups.
async function mayUse(user: Identity, skill: Skill, groups: () => Promise<Set<string>>) {
  if (skill.status !== "active") return false;
  let member = false;
  for (const w of skill.workspaces)
    if (await fullMember(user, w)) {
      member = true;
      break;
    }
  if (!member) return false;
  if (!skill.access.length) return true;
  if (skill.access.includes(`user:${user.id}`)) return true;
  const mine = await groups();
  return skill.access.some((p) => mine.has(p));
}
const groupsOnce = (user: Identity) => {
  let cached: Promise<Set<string>> | undefined;
  return () => (cached ??= personGroupKeys(user.id).then((keys) => new Set(keys)));
};

// The skills a person may use, in every workspace, by name.
export async function usableSkills(user: Identity): Promise<Skill[]> {
  if (user.demo) return [];
  const rows = await all<SkillRow>(
    "SELECT DISTINCT s.* FROM skills s JOIN skill_workspaces w ON w.skill_id=s.id JOIN members m ON m.workspace_id=w.workspace_id AND m.user_id=? WHERE s.status='active' ORDER BY s.name,s.created_at",
    user.id,
  );
  const groups = groupsOnce(user);
  const out: Skill[] = [];
  for (const skill of await loadSkills(rows)) if (await mayUse(user, skill, groups)) out.push(skill);
  return out;
}

// The names AI clients see: a skill's own name, and where two skills a
// person may use share one, the later one (by creation) gets the name of
// its first workspace as a suffix ("review-acme").
export async function promptNames(skills: Skill[]): Promise<Map<string, Skill>> {
  const byName = new Map<string, Skill>();
  const workspaceNames = new Map<string, string>();
  const slug = (text: string) =>
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "workspace";
  const sorted = [...skills].sort((a, b) => a.name.localeCompare(b.name) || a.created_at - b.created_at || a.id.localeCompare(b.id));
  for (const skill of sorted) {
    let name = skill.name;
    if (byName.has(name)) {
      const w = skill.workspaces[0];
      if (w && !workspaceNames.has(w)) workspaceNames.set(w, (await one<{ name: string }>("SELECT name FROM workspaces WHERE id=?", w))?.name || "");
      name = `${skill.name}-${slug(workspaceNames.get(w) || "")}`;
      for (let n = 2; byName.has(name); n++) name = `${skill.name}-${n}`;
    }
    byName.set(name, skill);
  }
  return byName;
}

// ---- The text an AI client receives ----

// lib/skill-render.ts fills it in; a missing required argument is refused.
export function renderSkill(skill: Pick<Skill, "body" | "arguments">, values: Record<string, unknown> = {}): string {
  const missing = missingArguments(skill.arguments, values);
  if (missing.length) throw new HttpError(400, `Das Argument „${missing[0]}“ fehlt.`);
  return fillSkill(skill.body, skill.arguments, values);
}
// A fetch by an AI client, for "last used" in the settings. Counting must
// never fail the fetch (an instance that is moving is read-only).
export async function noteSkillUse(skillId: string) {
  try {
    await run("UPDATE skills SET uses=uses+1,last_used_at=? WHERE id=?", Date.now(), skillId);
  } catch {}
}

// ---- Changes (POST /api/command) ----

async function checkPlaces(user: Identity, input: z.output<typeof skillInput>, skillId: string | undefined) {
  const workspaces = [...new Set(input.workspaceIds)];
  for (const w of workspaces)
    if (!user.isAdmin && (await memberRole(user, w)) !== "owner") throw new HttpError(403, "Skills bieten nur Eigentümer des Arbeitsbereichs an.");
  for (const w of workspaces) {
    if (!(await one("SELECT 1 FROM workspaces WHERE id=?", w))) throw new HttpError(404, "Arbeitsbereich nicht gefunden.");
    const clash = await one<{ id: string }>(
      "SELECT s.id FROM skills s JOIN skill_workspaces w ON w.skill_id=s.id WHERE w.workspace_id=? AND s.name=? AND s.id<>?",
      w,
      input.name,
      skillId ?? "",
    );
    if (clash) throw new HttpError(409, `Einen Skill „${input.name}“ gibt es in diesem Arbeitsbereich schon.`);
    const count = Number((await one<{ n: number }>("SELECT COUNT(*) n FROM skill_workspaces WHERE workspace_id=? AND skill_id<>?", w, skillId ?? ""))?.n ?? 0);
    if (count >= SKILLS_PER_WORKSPACE) throw new HttpError(409, "Dieser Arbeitsbereich hat schon die höchste Zahl an Skills.");
  }
  // Workspace groups must belong to one of the chosen workspaces; people
  // must be members of one.
  const access = [...new Set(input.access)];
  for (const p of access) {
    if (p.startsWith("user:")) {
      const uid = p.slice(5);
      const marks = workspaces.map(() => "?").join(",");
      if (!(await one(`SELECT 1 FROM members WHERE user_id=? AND workspace_id IN (${marks})`, uid, ...workspaces)))
        throw new HttpError(400, "Diese Person ist in keinem der gewählten Arbeitsbereiche.");
    } else if (isDirectoryKey(p)) {
      const name = directoryName(p);
      if (!name.trim() || name !== name.trim()) throw new HttpError(400, "Unbekannte Person oder Gruppe.");
    } else {
      const group = await one<{ workspace_id: string }>("SELECT workspace_id FROM groups WHERE id=?", p);
      if (!group || !workspaces.includes(group.workspace_id)) throw new HttpError(400, "Diese Gruppe gehört zu keinem der gewählten Arbeitsbereiche.");
    }
  }
  return { workspaces, access };
}
const snapshotOf = (s: Pick<Skill, "name" | "title" | "description" | "body" | "arguments" | "status" | "workspaces" | "access">) =>
  JSON.stringify({ name: s.name, title: s.title, description: s.description, body: s.body, arguments: s.arguments, status: s.status, workspaces: s.workspaces, access: s.access });
async function keepVersion(user: Identity, skillId: string, number: number, snapshot: string) {
  const source: SkillSource = viaToken(user) ? "token" : "browser";
  await run("INSERT INTO skill_versions(id,skill_id,number,snapshot,saved_by,saved_at,source) VALUES(?,?,?,?,?,?,?)", id(), skillId, number, snapshot, user.id, Date.now(), source);
  await run("DELETE FROM skill_versions WHERE skill_id=? AND number<=?", skillId, number - VERSIONS_KEPT);
}

// Creates a skill (no id) or changes one. Inside the command's transaction.
// With an API token always a draft – also a change to an active skill,
// which so goes offline until an owner activates it again.
export async function saveSkill(user: Identity, raw: unknown): Promise<{ id: string; version: number; status: SkillStatus }> {
  requireWriter(user);
  const input = skillInput.parse(raw);
  if (viaToken(user)) input.status = "draft";
  const existing = input.id ? await skillById(input.id) : undefined;
  if (input.id && !existing) throw new HttpError(404, "Skill nicht gefunden.");
  if (existing && !(await mayManageSkill(user, existing))) throw new HttpError(403, "Diesen Skill dürfen nur Eigentümer aller seiner Arbeitsbereiche ändern.");
  const { workspaces, access } = await checkPlaces(user, input, existing?.id);
  const now = Date.now();
  const skillId = existing?.id ?? id();
  const version = existing ? existing.version + 1 : 1;
  const args = JSON.stringify(input.arguments);
  const names = new Set<string>();
  for (const a of input.arguments) {
    if (names.has(a.name)) throw new HttpError(400, `Das Argument „${a.name}“ steht zweimal da.`);
    names.add(a.name);
  }
  if (existing)
    await run(
      "UPDATE skills SET name=?,title=?,description=?,body=?,arguments=?,status=?,version=?,updated_by=?,updated_at=? WHERE id=?",
      input.name,
      input.title,
      input.description,
      input.body,
      args,
      input.status,
      version,
      user.id,
      now,
      skillId,
    );
  else
    await run(
      "INSERT INTO skills(id,name,title,description,body,arguments,status,version,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      skillId,
      input.name,
      input.title,
      input.description,
      input.body,
      args,
      input.status,
      version,
      user.id,
      user.id,
      now,
      now,
    );
  await run("DELETE FROM skill_workspaces WHERE skill_id=?", skillId);
  for (const w of workspaces) await run("INSERT INTO skill_workspaces(skill_id,workspace_id) VALUES(?,?)", skillId, w);
  await run("DELETE FROM skill_access WHERE skill_id=?", skillId);
  for (const p of access) await run("INSERT INTO skill_access(skill_id,principal) VALUES(?,?)", skillId, p);
  await keepVersion(user, skillId, version, snapshotOf({ ...input, workspaces, access }));
  await auditAsync(user.id, existing ? "skill.update" : "skill.create", skillId, `${input.name} v${version} (${input.status}${viaToken(user) ? ", via API token" : ""})`);
  return { id: skillId, version, status: input.status };
}

export async function deleteSkill(user: Identity, raw: unknown) {
  requireWriter(user);
  const { id: skillId } = z.object({ id: z.uuid() }).parse(raw);
  const skill = await skillById(skillId);
  if (!skill) throw new HttpError(404, "Skill nicht gefunden.");
  if (!(await mayManageSkill(user, skill))) throw new HttpError(403, "Diesen Skill dürfen nur Eigentümer aller seiner Arbeitsbereiche ändern.");
  await run("DELETE FROM skills WHERE id=?", skillId);
  await auditAsync(user.id, "skill.delete", skillId, skill.name);
  return { ok: true };
}

// An earlier version back, saved as a new one. Its workspaces and access
// are checked again as on every save.
export async function restoreSkillVersion(user: Identity, raw: unknown) {
  const { id: skillId, version } = z.object({ id: z.uuid(), version: z.number().int().min(1) }).parse(raw);
  const stored = await one<{ snapshot: string }>("SELECT snapshot FROM skill_versions WHERE skill_id=? AND number=?", skillId, version);
  if (!stored) throw new HttpError(404, "Diese Version gibt es nicht mehr.");
  const snap = JSON.parse(stored.snapshot) as Omit<Skill, "id">;
  return await saveSkill(user, {
    id: skillId,
    name: snap.name,
    title: snap.title,
    description: snap.description,
    body: snap.body,
    arguments: snap.arguments,
    status: snap.status,
    workspaceIds: snap.workspaces,
    access: snap.access,
  });
}

// ---- The settings page (GET /api/skills?workspace=…) ----

export type SkillListEntry = Skill & {
  manage: boolean;
  versions: { number: number; saved_at: number; saved_by: string | null; source: SkillSource }[];
};
export async function skillSettings(user: Identity, workspaceId: string) {
  const role = await memberRole(user, workspaceId);
  if (!role || !(await fullMember(user, workspaceId))) throw new HttpError(403, "Keine Berechtigung für diesen Arbeitsbereich.");
  const owner = role === "owner" || !!user.isAdmin;
  const rows = await all<SkillRow>(
    "SELECT s.* FROM skills s JOIN skill_workspaces w ON w.skill_id=s.id WHERE w.workspace_id=? ORDER BY s.name",
    workspaceId,
  );
  const groups = groupsOnce(user);
  const skills: SkillListEntry[] = [];
  for (const skill of await loadSkills(rows)) {
    const manage = await mayManageSkill(user, skill);
    // Others see what they may use, without who else may.
    if (!manage && !owner && !(await mayUse(user, skill, groups))) continue;
    const versions = manage
      ? (await all<{ number: number; saved_at: number; saved_by: string | null; source: string }>("SELECT v.number,v.saved_at,u.name saved_by,v.source FROM skill_versions v LEFT JOIN users u ON u.id=v.saved_by WHERE v.skill_id=? ORDER BY v.number DESC LIMIT 20", skill.id)).map((v) => ({
          number: Number(v.number),
          saved_at: Number(v.saved_at),
          saved_by: v.saved_by,
          source: (v.source === "token" ? "token" : "browser") as SkillSource,
        }))
      : [];
    skills.push({ ...skill, access: manage || owner ? skill.access : [], manage, versions });
  }
  // What an owner can choose: their own workspaces, the people and groups
  // of those, directory groups by name.
  const workspaces = owner
    ? await all<{ id: string; name: string }>(
        user.isAdmin
          ? "SELECT id,name FROM workspaces ORDER BY name LIMIT 500"
          : "SELECT w.id,w.name FROM workspaces w JOIN members m ON m.workspace_id=w.id WHERE m.user_id=? AND m.role='owner' ORDER BY w.name LIMIT 500",
        ...(user.isAdmin ? [] : [user.id]),
      )
    : [];
  const ids = workspaces.map((w) => w.id);
  const marks = ids.map(() => "?").join(",") || "''";
  const people = owner
    ? await all<{ id: string; name: string; email: string }>(
        `SELECT DISTINCT u.id,u.name,u.email FROM users u JOIN members m ON m.user_id=u.id WHERE m.workspace_id IN (${marks}) ORDER BY u.name LIMIT 2000`,
        ...ids,
      )
    : [];
  const groupChoices: GroupChoice[] = owner
    ? [
        ...(
          await all<{ id: string; name: string; workspace: string; members: number }>(
            `SELECT g.id,g.name,w.name workspace,(SELECT COUNT(*) FROM group_members m WHERE m.group_id=g.id) members FROM groups g JOIN workspaces w ON w.id=g.workspace_id WHERE g.workspace_id IN (${marks}) ORDER BY w.name,g.name LIMIT 2000`,
            ...ids,
          )
        ).map((g) => ({ id: g.id, name: g.name, workspace: g.workspace, directory: false, members: Number(g.members) })),
        ...[...new Set([...(await all<{ sso_group: string }>("SELECT DISTINCT sso_group FROM sso_mappings LIMIT 2000")).map((m) => m.sso_group), ...skills.flatMap((s) => s.access.filter(isDirectoryKey).map(directoryName))])]
          .filter((name) => name && name.length <= MAX_DIRECTORY_NAME)
          .sort((a, b) => a.localeCompare(b))
          .map((name) => ({ id: directoryKey(name), name, workspace: null, directory: true, members: 0 })),
      ]
    : [];
  // Owners only: a member does not learn which other workspaces offer a skill.
  const offered = owner ? [...new Set(skills.flatMap((s) => s.workspaces))] : [];
  const workspaceNames = Object.fromEntries(
    offered.length ? (await all<{ id: string; name: string }>(`SELECT id,name FROM workspaces WHERE id IN (${offered.map(() => "?").join(",")})`, ...offered)).map((w) => [w.id, w.name]) : [],
  );
  return { owner, skills, workspaces, people, groups: groupChoices, workspaceNames };
}
