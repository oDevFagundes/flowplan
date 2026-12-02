// The tool catalogue for agents (openspec add-agents tasks 2.2 and 2.3):
// every tool has a group; change tools have a preview that checks what the
// call checks and changes nothing; the comment tool add_comment.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-tools-"));
process.env.APP_URL = "https://flowplan.example.test";
const { run, one, all, id } = await import("../lib/db");
const { createWorkspace, createPage } = await import("../lib/seed");
const { identityFromToken } = await import("../lib/auth");
const { command } = await import("../lib/api");
const { identityFromApiToken } = await import("../lib/api-tokens");
const { handleMcpMessage } = await import("../lib/mcp");
const { tools } = await import("../lib/tools/catalog");
const { TOOL_GROUPS } = await import("../lib/agents/types");
import type { Identity } from "../lib/types";

async function person(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, "[]", Date.now() + 3600_000);
  return (await identityFromToken(token))!;
}
async function tokenFor(user: Identity, scope: "read" | "write") {
  const { token } = (await command(user, { action: "token.create", name: `MCP ${scope}`, scope })) as { token: string };
  return (await identityFromApiToken(`Bearer ${token}`))!;
}
let seq = 0;
async function call(user: Identity, name: string, args: Record<string, unknown>) {
  const answer = (await handleMcpMessage(user, { jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } })) as unknown as {
    result: { content: { text: string }[]; isError?: boolean };
  };
  return { error: !!answer.result.isError, text: answer.result.content[0].text };
}
const tool = (name: string) => tools.find((t) => t.name === name)!;
const preview = (user: Identity, name: string, args: Record<string, unknown>) => tool(name).preview!(user, tool(name).input.parse(args) as never);

const ana = await person("Ana"),
  ben = await person("Ben"),
  cleo = await person("Cleo");
const wid = await createWorkspace(ana.id, "Team");
await run("INSERT INTO members VALUES(?,?,?)", wid, ben.id, "editor");
await run("INSERT INTO members VALUES(?,?,?)", wid, cleo.id, "viewer");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const doc = await createPage(wid, space, ana.id, "Release notes");
await command(ana, { action: "page.update", pageId: doc, patch: { title: "Release notes" } });
await run("UPDATE documents SET html=? WHERE page_id=?", "<h2>Intro</h2><p>Hello</p><h2>Known issues</h2><p>None</p>", doc);
const db = await createPage(wid, space, ana.id, "Defects", "database");
const fields = JSON.parse((await one<{ fields: string }>("SELECT fields FROM databases WHERE page_id=?", db))!.fields) as { id: string; name: string; type: string; access?: unknown }[];
const titleField = fields[0];
const { id: record } = (await command(ana, { action: "row.create", pageId: db, cells: { [titleField.id]: "First defect" } })) as { id: string };

// What a preview must leave alone.
async function counts() {
  const n = async (sql: string, ...args: string[]) => Number((await one<{ n: number }>(sql, ...args))!.n);
  return {
    pages: await n("SELECT COUNT(*) n FROM pages"),
    rows: await n("SELECT COUNT(*) n FROM rows"),
    snapshots: await n("SELECT COUNT(*) n FROM snapshots"),
    rowSnapshots: await n("SELECT COUNT(*) n FROM row_snapshots"),
    notifications: await n("SELECT COUNT(*) n FROM notifications"),
    comments: await n("SELECT COUNT(*) n FROM comments"),
    docHtml: (await one<{ html: string }>("SELECT html FROM documents WHERE page_id=?", doc))!.html,
    rowVersion: (await one<{ version: number; cells: string }>("SELECT version,cells FROM rows WHERE id=?", record))!,
    title: (await one<{ title: string }>("SELECT title FROM pages WHERE id=?", doc))!.title,
  };
}

test("every tool has a group (or null), and the change tools of agents have a preview", () => {
  for (const t of tools) assert.ok(t.group === null || (TOOL_GROUPS as readonly string[]).includes(t.group), t.name);
  const change = ["create_record", "update_record", "create_page", "append_to_page", "update_page", "add_comment"];
  for (const name of change) assert.equal(typeof tool(name).preview, "function", name);
  // Every tool an agent may change with has a preview; read tools are read-only.
  for (const t of tools.filter((t) => t.group && t.group !== "workflows")) assert.ok(!t.write || t.preview, `${t.name} writes without a preview`);
  assert.equal(tool("run_workflow").group, "workflows");
  assert.equal(tool("search").group, "read");
  assert.equal(tool("list_test_runs").group, "tests");
  assert.equal(tool("trash_page").group, null);
});

test("previews describe the change and change nothing", async () => {
  const before = await counts();
  const created = await preview(ben, "create_page", { workspaceId: wid, spaceId: space, title: "Retro", markdown: "# Notes" });
  assert.match(created.summary, /Create page “Retro”/);
  const appended = await preview(ben, "append_to_page", { pageId: doc, markdown: "More" });
  assert.equal(appended.target.pageId, doc);
  const updated = await preview(ben, "update_page", { pageId: doc, markdown: "Fixed", section: "Known issues", title: "Notes 1.6" });
  assert.match(updated.summary, /rename to “Notes 1.6”.*replace section “Known issues”/);
  assert.ok(updated.target.revision);
  const record1 = await preview(ben, "create_record", { databaseId: db, properties: { [titleField.name]: "Login fails" } });
  assert.match(record1.summary, /Create a record “Login fails” in “Defects”/);
  assert.deepEqual(record1.view.cells, [{ name: titleField.name, value: "Login fails" }]);
  const record2 = await preview(ben, "update_record", { databaseId: db, recordId: record, properties: { [titleField.name]: "Renamed" } });
  assert.equal(record2.target.rowId, record);
  assert.equal(record2.target.version, before.rowVersion.version);
  const comment = await preview(cleo, "add_comment", { pageId: db, recordId: record, markdown: "Seen it @Ana" });
  assert.match(comment.summary, /Comment on “Defects”/);
  assert.deepEqual(await counts(), before, "no version, record, page, comment or notification");
});

test("previews refuse what the call would refuse: rights, field permissions, locked for AI, a missing section", async () => {
  // A viewer may not change.
  await assert.rejects(preview(cleo, "append_to_page", { pageId: doc, markdown: "x" }), (e: { status?: number }) => e.status === 403);
  await assert.rejects(preview(cleo, "create_record", { databaseId: db, properties: { [titleField.name]: "x" } }), (e: { status?: number }) => e.status === 403);
  await assert.rejects(preview(cleo, "create_page", { workspaceId: wid, spaceId: space, title: "x" }), (e: { status?: number }) => e.status === 403);
  // A property only owners may write.
  const guarded = fields.map((f, i) => (i === 1 ? { ...f, access: { write: "owners" } } : f));
  await run("UPDATE databases SET fields=? WHERE page_id=?", JSON.stringify(guarded), db);
  try {
    await assert.rejects(preview(ben, "update_record", { databaseId: db, recordId: record, properties: { [fields[1].name]: "x" } }));
    // The call refuses it as well.
    const writer = await tokenFor(ben, "write");
    assert.equal((await call(writer, "update_record", { databaseId: db, recordId: record, properties: { [fields[1].name]: "x" } })).error, true);
  } finally {
    await run("UPDATE databases SET fields=? WHERE page_id=?", JSON.stringify(fields), db);
  }
  // Locked for AI.
  await run("INSERT INTO ai_blocks(target_id,kind,workspace_id,created_by,created_at) VALUES(?,?,?,?,?)", doc, "page", wid, ana.id, Date.now());
  try {
    await assert.rejects(preview(ben, "append_to_page", { pageId: doc, markdown: "x" }), /KI gesperrt/);
    await assert.rejects(preview(ben, "add_comment", { pageId: doc, markdown: "x" }), /KI gesperrt/);
  } finally {
    await run("DELETE FROM ai_blocks WHERE target_id=?", doc);
  }
  await assert.rejects(preview(ben, "update_page", { pageId: doc, markdown: "x", section: "Nope" }), /No heading/);
  await assert.rejects(preview(ben, "update_page", { pageId: doc, markdown: "x", revision: "stale" }), /outdated revision/);
});

test("add_comment: with a write token on a page and a record, notifications as in the browser; refused with a read token", async () => {
  const writer = await tokenFor(ben, "write");
  await command(ana, { action: "page.follow", pageId: doc, follow: true }).catch(() => {});
  const notesBefore = Number((await one<{ n: number }>("SELECT COUNT(*) n FROM notifications WHERE user_id=?", ana.id))!.n);
  const onPage = await call(writer, "add_comment", { pageId: doc, markdown: "Looks good, @Ana" });
  assert.equal(onPage.error, false, onPage.text);
  const answer = JSON.parse(onPage.text) as { commentId: string; url: string };
  const stored = (await one<{ body: string; author_id: string; row_id: string | null }>("SELECT body,author_id,row_id FROM comments WHERE id=?", answer.commentId))!;
  assert.deepEqual(stored, { body: "Looks good, @Ana", author_id: ben.id, row_id: null });
  const notesAfter = await all<{ kind: string }>("SELECT kind FROM notifications WHERE user_id=?", ana.id);
  assert.ok(notesAfter.length > notesBefore, "Ana is notified");
  assert.ok(notesAfter.some((n) => n.kind === "mention"));
  const onRecord = await call(writer, "add_comment", { pageId: db, recordId: record, markdown: "On the record" });
  assert.equal(onRecord.error, false, onRecord.text);
  assert.equal((await one<{ row_id: string }>("SELECT row_id FROM comments WHERE id=?", JSON.parse(onRecord.text).commentId))!.row_id, record);
  // A read token may only read.
  const reader = await tokenFor(ben, "read");
  const refused = await call(reader, "add_comment", { pageId: doc, markdown: "No" });
  assert.equal(refused.error, true);
  assert.match(refused.text, /only read/);
});
