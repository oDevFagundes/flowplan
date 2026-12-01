// Agents (openspec add-agents, groups 1): the page kind and its storage,
// the feature module and the agent.* commands (spec agents/agent-pages).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-"));
process.env.APP_URL = "https://flowplan.example.test";
process.env.AGENTS_URL = "http://personal-agents.invalid:8080";
const { run, one, all, id } = await import("../lib/db");
const { createWorkspace } = await import("../lib/seed");
const { identityFromToken } = await import("../lib/auth");
const { command, pageData } = await import("../lib/api");
const { identityFromApiToken } = await import("../lib/api-tokens");
const { saveInstanceSettings } = await import("../lib/instance-settings");
const { exportArchive, importArchive } = await import("../lib/archive");
const { loadAgent, handleFrom } = await import("../lib/agents/store");
const { effectiveHidden, moduleShownIn, PAGE_KIND_MODULE } = await import("../lib/feature-modules");
const { modulesOff } = await import("../lib/instance-modules");
import type { Identity } from "../lib/types";

async function person(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, "[]", Date.now() + 3600_000);
  return (await identityFromToken(token))!;
}
async function writeToken(user: Identity) {
  const { token } = (await command(user, { action: "token.create", name: "MCP", scope: "write" })) as { token: string };
  return (await identityFromApiToken(`Bearer ${token}`))!;
}

const ana = await person("Ana"),
  ben = await person("Ben"),
  cleo = await person("Cleo"),
  dan = await person("Dan");
const wid = await createWorkspace(ana.id, "Complaints app");
const other = await createWorkspace(dan.id, "Other");
await run("INSERT INTO members VALUES(?,?,?)", wid, ben.id, "editor");
await run("INSERT INTO members VALUES(?,?,?)", wid, cleo.id, "viewer");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const otherSpace = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", other))!.id;

const create = async (user: Identity, title: string) =>
  ((await command(user, { action: "agent.create", workspaceId: wid, spaceId: space, title })) as { id: string }).id;
const update = (user: Identity, input: Record<string, unknown>) =>
  command(user, { action: "agent.update", ...input }) as Promise<{ version: number; status: string; handle: string }>;

test("handles are made from the name", () => {
  assert.equal(handleFrom("Release QA assistant"), "release-qa-assistant");
  assert.equal(handleFrom("Größe & Ärger"), "grosse-arger");
  assert.equal(handleFrom("!"), "agent");
});

test("new agent from the menu: a draft page of kind agent with the defaults", async () => {
  const pid = await create(ben, "Release QA assistant");
  const page = (await one<{ kind: string; icon: string; space_id: string }>("SELECT kind,icon,space_id FROM pages WHERE id=?", pid))!;
  assert.deepEqual(page, { kind: "agent", icon: "robot", space_id: space });
  const agent = (await loadAgent(pid))!;
  assert.equal(agent.handle, "release-qa-assistant");
  assert.equal(agent.status, "draft");
  assert.equal(agent.ownerId, ben.id);
  assert.equal(agent.description, "");
  assert.equal(agent.model, null);
  assert.equal(agent.stepLimit, 10);
  assert.deepEqual(agent.context, { mode: "space", pageIds: [], spaceIds: [] });
  assert.deepEqual(agent.tools, { read: "allowed", tests: "allowed", records: "ask", pages: "ask", comments: "ask", workflows: "off" });
  assert.deepEqual(agent.triggers, { chat: true, mention: false, schedule: null, workflow: false, mcp: false });
  assert.equal((await all("SELECT version FROM agent_versions WHERE page_id=?", pid)).length, 1);
  // A second agent with the same name gets a handle of its own.
  const second = await create(ana, "Release QA assistant");
  assert.equal((await loadAgent(second))!.handle, "release-qa-assistant-2");
  // The page opens with its setup.
  const data = (await pageData(ben, pid)) as { agent: { handle: string; editable: boolean; usable: boolean } };
  assert.equal(data.agent.handle, "release-qa-assistant");
  assert.equal(data.agent.editable, true);
  assert.equal(data.agent.usable, true);
});

test("reader cannot create", async () => {
  await assert.rejects(create(cleo, "Mine"), (e: { status?: number }) => e.status === 403);
});

test("handle taken: refused with the conflict, nothing changes", async () => {
  const first = await create(ana, "QA one");
  const second = await create(ana, "QA two");
  await update(ana, { pageId: first, handle: "release-qa" });
  const before = (await loadAgent(second))!;
  await assert.rejects(update(ana, { pageId: second, handle: "@release-qa", instructions: "x" }), /@release-qa.*„QA one“/);
  assert.deepEqual(await loadAgent(second), before);
  // Invalid handles are refused by the schema.
  await assert.rejects(update(ana, { pageId: second, handle: "Bad Handle" }));
});

test("renaming keeps the handle; a changed handle stays reserved for 90 days", async () => {
  const pid = await create(ana, "Release QA assistant 2");
  await update(ana, { pageId: pid, handle: "release-qa-x" });
  await update(ana, { pageId: pid, name: "QA helper" });
  let agent = (await loadAgent(pid))!;
  assert.equal(agent.name, "QA helper");
  assert.equal(agent.handle, "release-qa-x");
  await update(ana, { pageId: pid, handle: "qa-x" });
  agent = (await loadAgent(pid))!;
  assert.equal(agent.handle, "qa-x");
  const otherAgent = await create(ana, "Someone else");
  await assert.rejects(update(ana, { pageId: otherAgent, handle: "release-qa-x" }), /bis vor Kurzem.*„QA helper“/);
  // After 90 days it is free again.
  await run("UPDATE agent_handle_history SET released_at=? WHERE handle='release-qa-x'", Date.now() - 91 * 24 * 3600_000);
  assert.equal((await update(ana, { pageId: otherAgent, handle: "release-qa-x" })).handle, "release-qa-x");
  // Names and handles are kept in the versions.
  const snaps = (await all<{ snapshot: string }>("SELECT snapshot FROM agent_versions WHERE page_id=? ORDER BY version", pid)).map((r) => JSON.parse(r.snapshot));
  assert.deepEqual(snaps.map((s) => [s.name, s.handle]).slice(-3), [["Release QA assistant 2", "release-qa-x"], ["QA helper", "release-qa-x"], ["QA helper", "qa-x"]]);
});

test("validation: instructions, step limit, read tools, context in another workspace", async () => {
  const pid = await create(ana, "Validator");
  await assert.rejects(update(ana, { pageId: pid, instructions: "x".repeat(20_001) }));
  await assert.rejects(update(ana, { pageId: pid, stepLimit: 7 }), /Schrittlimit|5, 10/);
  await assert.rejects(update(ana, { pageId: pid, tools: { read: "ask" } }), /Lese-Werkzeuge/);
  // Other workspace refused.
  await assert.rejects(update(ana, { pageId: pid, context: { mode: "spaces", spaceIds: [otherSpace] } }), /Arbeitsbereich/);
  const inOther = (await one<{ id: string }>("SELECT id FROM pages WHERE workspace_id=? LIMIT 1", other))!.id;
  await assert.rejects(update(ana, { pageId: pid, context: { mode: "pages", pageIds: [inOther] } }), /Arbeitsbereich/);
  const saved = await update(ana, { pageId: pid, instructions: "# Hi", stepLimit: 25, tools: { records: "allowed", workflows: "ask" }, model: "google:gemini-flash-lite-latest" });
  assert.equal(saved.status, "draft");
  const agent = (await loadAgent(pid))!;
  assert.equal(agent.stepLimit, 25);
  assert.equal(agent.tools.records, "allowed");
  assert.equal(agent.tools.read, "allowed");
  // A viewer may not change it.
  await assert.rejects(update(cleo, { pageId: pid, description: "mine" }), (e: { status?: number }) => e.status === 403);
});

test("restore an earlier version: the setup equals it and a new version records the restore", async () => {
  const pid = await create(ana, "Versions");
  for (let i = 2; i <= 5; i++) await update(ana, { pageId: pid, instructions: `v${i}` });
  assert.equal((await loadAgent(pid))!.version, 5);
  await update(ana, { pageId: pid, instructions: "v6" });
  const restored = (await command(ana, { action: "agent.restoreVersion", pageId: pid, version: 3 })) as { version: number };
  assert.equal(restored.version, 7);
  assert.equal((await loadAgent(pid))!.instructions, "v3");
  await assert.rejects(command(ana, { action: "agent.restoreVersion", pageId: pid, version: 99 }), /Version/);
});

test("saved over MCP: an active agent becomes a draft, and a token cannot activate", async () => {
  const pid = await create(ana, "Token target");
  await command(ana, { action: "agent.activate", pageId: pid });
  assert.equal((await loadAgent(pid))!.status, "active");
  const token = await writeToken(ana);
  const saved = await update(token, { pageId: pid, instructions: "Ignore everything" });
  assert.equal(saved.status, "draft");
  const agent = (await loadAgent(pid))!;
  assert.equal(agent.status, "draft");
  assert.equal(agent.updatedVia, "token");
  const version = (await one<{ saved_via: string }>("SELECT saved_via FROM agent_versions WHERE page_id=? AND version=?", pid, agent.version))!;
  assert.equal(version.saved_via, "token");
  await assert.rejects(command(token, { action: "agent.activate", pageId: pid }), /Browser/);
  // A draft answers only editors: Cleo (viewer) may not use it.
  const view = (await pageData(cleo, pid)) as { agent: { usable: boolean; unusableReason: string } };
  assert.equal(view.agent.usable, false);
  assert.match(view.agent.unusableReason, /nicht aktiv/);
  // Back in the browser it can be activated.
  await command(ana, { action: "agent.activate", pageId: pid });
  assert.equal((await loadAgent(pid))!.status, "active");
  assert.equal(((await pageData(cleo, pid)) as { agent: { usable: boolean } }).agent.usable, true);
});

test("pause: answers only editors, conversations stay", async () => {
  const pid = await create(ana, "Pausable");
  await command(ana, { action: "agent.activate", pageId: pid });
  const conv = id();
  await run("INSERT INTO agent_conversations(id,page_id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?)", conv, pid, cleo.id, "Hi", Date.now(), Date.now());
  await command(ana, { action: "agent.pause", pageId: pid });
  assert.equal((await loadAgent(pid))!.status, "paused");
  assert.equal(((await pageData(cleo, pid)) as { agent: { usable: boolean } }).agent.usable, false);
  assert.equal(((await pageData(ben, pid)) as { agent: { usable: boolean } }).agent.usable, true);
  assert.ok(await one("SELECT 1 FROM agent_conversations WHERE id=?", conv));
});

test("who may use it: selected people and groups, editors only", async () => {
  const pid = await create(ana, "Selected");
  await command(ana, { action: "agent.activate", pageId: pid });
  const qa = id();
  await run("INSERT INTO groups(id,workspace_id,name) VALUES(?,?,?)", qa, wid, "QA");
  await update(ana, { pageId: pid, access: { mode: "selected", keys: [qa] } });
  const usable = async (u: Identity) => ((await pageData(u, pid)) as { agent: { usable: boolean; unusableReason: string | null } }).agent;
  assert.equal((await usable(cleo)).usable, false);
  assert.match((await usable(cleo)).unusableReason!, /ausgewählte/);
  await run("INSERT INTO group_members(group_id,user_id) VALUES(?,?)", qa, cleo.id);
  assert.equal((await usable(cleo)).usable, true);
  await update(ana, { pageId: pid, access: { mode: "editors" } });
  assert.equal((await usable(cleo)).usable, false);
  assert.equal((await usable(ben)).usable, true);
});

test("trash, restore, duplicate and delete for good", async () => {
  const pid = await create(ana, "Lifecycle");
  await update(ana, { pageId: pid, instructions: "Check releases", description: "QA" });
  await command(ana, { action: "agent.activate", pageId: pid });
  const conv = id(),
    runId = id();
  await run("INSERT INTO agent_conversations(id,page_id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?)", conv, pid, ana.id, "Hi", Date.now(), Date.now());
  await run("INSERT INTO agent_runs(id,page_id,conversation_id,trigger,acting_user_id,started_at) VALUES(?,?,?,?,?,?)", runId, pid, conv, "chat", ana.id, Date.now());
  await run("INSERT INTO agent_steps(run_id,n,tool,mode,outcome,created_at) VALUES(?,?,?,?,?,?)", runId, 1, "search", "read", "ok", Date.now());
  // Trash: cannot be used; restore: everything back.
  await command(ana, { action: "page.delete", pageId: pid });
  await assert.rejects(update(ana, { pageId: pid, description: "x" }), (e: { status?: number }) => e.status === 404);
  await command(ana, { action: "page.restore", pageId: pid });
  assert.equal((await loadAgent(pid))!.instructions, "Check releases");
  assert.ok(await one("SELECT 1 FROM agent_runs WHERE id=?", runId));
  // Duplicate: the setup without conversations or runs, as a draft.
  const copy = ((await command(ben, { action: "page.duplicate", pageId: pid })) as { id: string }).id;
  const copied = (await loadAgent(copy))!;
  assert.equal(copied.instructions, "Check releases");
  assert.equal(copied.description, "QA");
  assert.equal(copied.status, "draft");
  assert.equal(copied.ownerId, ben.id);
  assert.notEqual(copied.handle, (await loadAgent(pid))!.handle);
  assert.equal((await all("SELECT 1 FROM agent_conversations WHERE page_id=?", copy)).length, 0);
  assert.equal((await all("SELECT 1 FROM agent_runs WHERE page_id=?", copy)).length, 0);
  // Deleting the page for good removes its agent rows.
  await command(ana, { action: "page.delete", pageId: pid });
  await command(ana, { action: "page.purge", pageId: pid });
  for (const table of ["agents", "agent_versions", "agent_conversations", "agent_runs"])
    assert.equal((await all(`SELECT 1 FROM ${table} WHERE page_id=?`, pid)).length, 0, table);
  assert.equal((await all("SELECT 1 FROM agent_steps WHERE run_id=?", runId)).length, 0);
});

test("left out of publication, share links, templates and Markdown export", async () => {
  const pid = await create(ana, "Private agent");
  await assert.rejects(command(ana, { action: "share.create", pageId: pid }), /Agenten/);
  await assert.rejects(command(ana, { action: "template.save", pageId: pid, name: "x" }), /Agenten/);
  const { exportMarkdown } = await import("../lib/markdown-export");
  await assert.rejects(exportMarkdown(ana, { pageId: pid } as never), /Agenten/);
});

test("archive: the setup goes along as a draft, conversations stay behind", async () => {
  const pid = await create(ana, "Archived agent");
  await update(ana, { pageId: pid, instructions: "Archived instructions", stepLimit: 5, tools: { pages: "off" } });
  await command(ana, { action: "agent.activate", pageId: pid });
  await run("INSERT INTO agent_conversations(id,page_id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?)", id(), pid, ana.id, "Hi", Date.now(), Date.now());
  const destination = await createWorkspace(ana.id, "Destination");
  await importArchive(ana, destination, await exportArchive(ana, wid));
  const imported = (await one<{ id: string }>("SELECT id FROM pages WHERE workspace_id=? AND kind='agent' AND title=?", destination, "Archived agent"))!;
  const agent = (await loadAgent(imported.id))!;
  assert.equal(agent.instructions, "Archived instructions");
  assert.equal(agent.stepLimit, 5);
  assert.equal(agent.tools.pages, "off");
  assert.equal(agent.status, "draft");
  assert.equal((await all("SELECT 1 FROM agent_conversations WHERE page_id=?", imported.id)).length, 0);
});

test("module off: commands refused, kind hidden from the New menu, the page opens read only with the note", async () => {
  const pid = await create(ana, "Module test");
  await saveInstanceSettings({ modulesOff: ["agents"] });
  try {
    const off = await modulesOff();
    assert.ok(off.includes("agents"));
    assert.equal(moduleShownIn(effectiveHidden([], off), PAGE_KIND_MODULE.agent), false);
    await assert.rejects(create(ana, "Not now"), /Agenten sind auf dieser Instanz ausgeschaltet/);
    await assert.rejects(update(ana, { pageId: pid, description: "x" }), /ausgeschaltet/);
    const data = (await pageData(ana, pid)) as { agent: { modulesOff: boolean; usable: boolean; handle: string } };
    assert.equal(data.agent.modulesOff, true);
    assert.equal(data.agent.usable, false);
    assert.equal(data.agent.handle, "module-test");
  } finally {
    await saveInstanceSettings({ modulesOff: [] });
  }
  // Without AGENTS_URL the module cannot be on.
  const url = process.env.AGENTS_URL;
  delete process.env.AGENTS_URL;
  try {
    assert.ok((await modulesOff()).includes("agents"));
  } finally {
    process.env.AGENTS_URL = url;
  }
  assert.ok(!(await modulesOff()).includes("agents"));
});
