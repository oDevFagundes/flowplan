// An agent's context (lib/agents/scope.ts, openspec add-agents task 4.1):
// whole space, selected pages with sub-pages, extra spaces, pages added
// later, and pages of another space or workspace.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-agents-scope-"));
const { run, one, id } = await import("../lib/db");
const { createWorkspace, createPage } = await import("../lib/seed");
const { contextChecker } = await import("../lib/agents/scope");

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Ana", "ana@example.test");
const wid = await createWorkspace(uid, "Complaints app");
const other = await createWorkspace(uid, "Other");
const space = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", wid))!.id;
const otherWsSpace = (await one<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=?", other))!.id;
const second = id();
await run("INSERT INTO spaces(id,workspace_id,name,icon,visibility,owner_id) VALUES(?,?,?,?,?,?)", second, wid, "Release", "", "team", uid);

const plan = await createPage(wid, space, uid, "Complaints test plan", "database");
const defects = await createPage(wid, space, uid, "Defects", "database");
const notes = await createPage(wid, space, uid, "Release 1.6 notes");
const below = await createPage(wid, space, uid, "Run notes", "document", plan);
const deeper = await createPage(wid, space, uid, "Deeper", "document", below);
const inSecond = await createPage(wid, second, uid, "In release space");
const inOther = await createPage(other, otherWsSpace, uid, "Elsewhere");

const agent = (context: { mode: "space" | "pages" | "spaces"; pageIds?: string[]; spaceIds?: string[] }) =>
  contextChecker({ workspaceId: wid, spaceId: space, context: { pageIds: [], spaceIds: [], ...context } });

test("whole space: its pages, not another space or workspace", async () => {
  const c = agent({ mode: "space" });
  for (const p of [plan, defects, notes, below, deeper]) assert.equal(await c.page(p), true);
  assert.equal(await c.page(inSecond), false);
  assert.equal(await c.page(inOther), false);
  assert.equal(await c.page(id()), false, "unknown page");
});

test("selected pages: them and everything below, nothing else", async () => {
  const c = agent({ mode: "pages", pageIds: [plan, defects] });
  for (const p of [plan, defects, below, deeper]) assert.equal(await c.page(p), true);
  assert.equal(await c.page(notes), false);
  assert.equal(await c.page(inSecond), false);
  // A page added later below a selected one is inside.
  const later = await createPage(wid, space, uid, "Added later", "document", defects);
  assert.equal(await agent({ mode: "pages", pageIds: [plan, defects] }).page(later), true);
});

test("extra spaces: its own and the chosen ones of the same workspace", async () => {
  const c = agent({ mode: "spaces", spaceIds: [second] });
  assert.equal(await c.page(notes), true);
  assert.equal(await c.page(inSecond), true);
  assert.equal(await c.page(inOther), false);
  // A space of another workspace never counts, even if listed.
  assert.equal(await agent({ mode: "spaces", spaceIds: [otherWsSpace] }).page(inOther), false);
  const later = await createPage(wid, second, uid, "Added later to the space");
  assert.equal(await agent({ mode: "spaces", spaceIds: [second] }).page(later), true);
});

test("filter keeps the items whose page lies inside", async () => {
  const c = agent({ mode: "pages", pageIds: [plan] });
  const items = [{ id: plan }, { id: notes }, { id: deeper }, { id: inOther }, { id: "" }];
  assert.deepEqual((await c.filter(items, (i) => i.id)).map((i) => i.id), [plan, deeper]);
});
