// Test plans and runs (openspec/changes/add-test-plans, lib/test-runs.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../lib/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-test-runs-"));
const { id, run, one, all } = await import("../lib/db");
const { command, database, bootstrap } = await import("../lib/api");
const { createWorkspace } = await import("../lib/seed");
const { testRunDetail, testRunList } = await import("../lib/test-runs");

async function user(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@test.invalid`);
  return { id: uid, name, email: `${name}@test.invalid`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await user("owner");
const tester = await user("tester");
const reader = await user("reader");
const wid = await createWorkspace(owner.id, "QA");
await run("INSERT INTO members VALUES(?,?,?)", wid, tester.id, "editor");
await run("INSERT INTO members VALUES(?,?,?)", wid, reader.id, "viewer");
const boot = await bootstrap(owner, wid);
const space = boot.spaces[0].id;
const act = async (body: Record<string, unknown>, who: Identity = owner): Promise<any> => await command(who, body);

const stories = (await act({ action: "page.create", workspaceId: wid, spaceId: space, kind: "database", title: "User stories", databaseKind: "empty" })).id as string;
const story = (await act({ action: "row.create", pageId: stories, cells: { title: "US-101 Customer registers a complaint" } })).id as string;
const planId = (await act({ action: "page.create", workspaceId: wid, spaceId: space, kind: "database", title: "Complaints · Test plan", databaseKind: "testplan", requirementPage: stories })).id as string;
const plan = await database(planId);
const suites = ["Intake", "Closing"];
await act({
  action: "database.update",
  pageId: planId,
  version: plan.version,
  fields: plan.fields.map((f) => (f.id === "suite" ? { ...f, options: suites } : f)),
  views: plan.views,
});
// Last result's options in order Passed, Failed, Blocked, Skipped, Not run (in the content language).
const R = plan.fields.find((f) => f.id === "lastResult")!.options!;
const cells = async (rid: string) => JSON.parse((await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", rid))!.cells) as Record<string, unknown>;
const tc = async (title: string, suite: string, extra: Record<string, unknown> = {}) =>
  (await act({ action: "row.create", pageId: planId, cells: { title, suite, steps: "Open\nSave", expected: "Saved", ...extra } })).id as string;
const c1 = await tc("Register a complaint", "Intake", { requirement: [story], link: "https://example.atlassian.net/browse/CH-101" });
const c2 = await tc("Reject without batch", "Intake");
const c3 = await tc("Close needs a resolution", "Closing");
const c4 = await tc("No suite yet", "");

test("a test plan starts with the test case fields and the two views", async () => {
  const db = await database(planId);
  assert.deepEqual(
    db.fields.map((f) => [f.id, f.type]),
    [
      ["title", "text"],
      ["suite", "select"],
      ["priority", "select"],
      ["pre", "text"],
      ["steps", "text"],
      ["expected", "text"],
      ["requirement", "relation"],
      ["link", "url"],
      ["lastResult", "select"],
    ],
  );
  assert.equal(db.fields.find((f) => f.id === "requirement")!.relationPage, stories);
  assert.deepEqual(db.views.map((v) => [v.type, v.groupBy]), [["table", "suite"], ["testrun", undefined]]);
});

test("a requirement database from another kind of page is refused", async () => {
  const doc = (await act({ action: "page.create", workspaceId: wid, spaceId: space, kind: "document", title: "Notes" })).id;
  await assert.rejects(
    async () => await act({ action: "page.create", workspaceId: wid, spaceId: space, kind: "database", title: "Bad", databaseKind: "testplan", requirementPage: doc }),
    /Datenbank in diesem Arbeitsbereich/,
  );
});

test("starting a run copies the chosen suites' cases in suite order", async () => {
  const started = await act({ action: "testrun.start", pageId: planId, name: "Sprint 14 regression", build: "1.4.0", env: "TST", suites: ["Closing", "Intake"] });
  assert.equal(started.cases, 3);
  const detail = await testRunDetail(owner, planId, started.id);
  assert.deepEqual(detail.cases.map((c) => c.rowId), [c1, c2, c3]);
  assert.equal(detail.run.state, "active");
  const first = detail.cases[0].snapshot;
  assert.equal(first.title, "Register a complaint");
  assert.equal(first.suite, "Intake");
  assert.deepEqual(first.fields.find((f) => f.id === "requirement")!.links, [{ id: story, title: "US-101 Customer registers a complaint" }]);
  assert.equal(first.fields.find((f) => f.id === "link")!.text, "https://example.atlassian.net/browse/CH-101");
  // "" is "No suite"; all suites by default.
  const all = await act({ action: "testrun.start", pageId: planId, name: "Everything" });
  assert.equal(all.cases, 4);
  assert.equal((await testRunDetail(owner, planId, all.id)).cases.at(-1)!.rowId, c4);
  await act({ action: "testrun.delete", pageId: planId, runId: all.id });
  await act({ action: "testrun.delete", pageId: planId, runId: started.id });
});

test("empty starts, readers and bad testers are refused", async () => {
  await assert.rejects(async () => await act({ action: "testrun.start", pageId: planId, name: "Nothing", suites: ["Missing"] }), /mindestens eine Suite/);
  await assert.rejects(async () => await act({ action: "testrun.start", pageId: planId, name: "" }));
  await assert.rejects(async () => await act({ action: "testrun.start", pageId: planId, name: "Reader" }, reader), (e: any) => e.status === 403);
  await assert.rejects(async () => await act({ action: "testrun.start", pageId: planId, name: "Stranger", testerId: id() }), /kein Mitglied/);
});

test("recording results, Last result, completing, reopening and the report", async () => {
  const first = (await act({ action: "testrun.start", pageId: planId, name: "Sprint 14", suites: suites })).id;
  await act({ action: "testrun.record", pageId: planId, runId: first, rowId: c1, status: "passed" });
  await act({ action: "testrun.record", pageId: planId, runId: first, rowId: c2, status: "passed" }, tester);
  await act({ action: "testrun.record", pageId: planId, runId: first, rowId: c3, status: "blocked", actual: "SMTP down" });
  assert.equal((await cells(c1)).lastResult, R[0]);
  assert.equal((await cells(c3)).lastResult, R[2]);
  await act({ action: "testrun.complete", pageId: planId, runId: first });
  await assert.rejects(async () => await act({ action: "testrun.record", pageId: planId, runId: first, rowId: c1, status: "failed", defect: "https://x.test/1" }), /abgeschlossen/);

  const second = (await act({ action: "testrun.start", pageId: planId, name: "Sprint 15", suites: suites })).id;
  await assert.rejects(async () => await act({ action: "testrun.record", pageId: planId, runId: second, rowId: c2, status: "failed" }), /Link zum Fehler/);
  await act({ action: "testrun.record", pageId: planId, runId: second, rowId: c2, status: "failed", actual: "No message", defect: "https://example.atlassian.net/browse/CH-201" });
  await act({ action: "testrun.record", pageId: planId, runId: second, rowId: c3, status: "passed" });
  const detail = await testRunDetail(owner, planId, second);
  const version = detail.cases.find((c) => c.rowId === c2)!.version;
  await assert.rejects(async () => await act({ action: "testrun.record", pageId: planId, runId: second, rowId: c2, status: "failed", defect: "https://x.test/2", version: version - 1 }), (e: any) => e.status === 409);
  assert.equal((await cells(c2)).lastResult, R[1]);

  // An older run changed after reopening does not overwrite the newer result.
  await act({ action: "testrun.reopen", pageId: planId, runId: first });
  await act({ action: "testrun.record", pageId: planId, runId: first, rowId: c2, status: "skipped" });
  assert.equal((await cells(c2)).lastResult, R[1]);
  await act({ action: "testrun.record", pageId: planId, runId: first, rowId: c2, status: "passed" });
  await act({ action: "testrun.complete", pageId: planId, runId: first });

  const report = (await testRunDetail(owner, planId, second)).report;
  assert.deepEqual(report.counts, { passed: 1, failed: 1, blocked: 0, skipped: 0, notrun: 1 });
  assert.equal(report.passRate, 50);
  assert.deepEqual(report.problems.map((p) => [p.rowId, p.status, p.defect]), [[c2, "failed", "https://example.atlassian.net/browse/CH-201"]]);
  assert.equal(report.comparison!.name, "Sprint 14");
  assert.deepEqual(report.comparison!.newFailures.map((x) => x.rowId), [c2]);
  assert.deepEqual(report.comparison!.fixed.map((x) => x.rowId), [c3]);
  assert.deepEqual(report.suites.map((s) => [s.name, s.counts.passed, s.counts.failed]), [["Intake", 0, 1], ["Closing", 1, 0]]);
  assert.equal((await testRunDetail(owner, planId, first)).report.comparison, null);

  const done = await act({ action: "testrun.complete", pageId: planId, runId: second });
  assert.equal(done.totals.notrun, 1);
  const list = await testRunList(reader, planId);
  assert.deepEqual(list.runs.map((r) => [r.name, r.state, r.counts.passed]), [["Sprint 15", "completed", 1], ["Sprint 14", "completed", 2]]);

  // Deleting the newest run gives Last result back to the older one.
  await act({ action: "testrun.delete", pageId: planId, runId: second });
  assert.equal((await cells(c2)).lastResult, R[0]);
  await act({ action: "testrun.delete", pageId: planId, runId: first });
  assert.equal((await cells(c2)).lastResult, R[4]);
});

test("a pass rate counts only passed, failed and blocked", async () => {
  const r = (await act({ action: "testrun.start", pageId: planId, name: "Rates" })).id;
  await act({ action: "testrun.record", pageId: planId, runId: r, rowId: c1, status: "skipped" });
  assert.equal((await testRunDetail(owner, planId, r)).report.passRate, null);
  await act({ action: "testrun.record", pageId: planId, runId: r, rowId: c2, status: "passed" });
  await act({ action: "testrun.record", pageId: planId, runId: r, rowId: c3, status: "passed" });
  await act({ action: "testrun.record", pageId: planId, runId: r, rowId: c4, status: "blocked" });
  assert.equal((await testRunDetail(owner, planId, r)).report.passRate, 67);
  await act({ action: "testrun.delete", pageId: planId, runId: r });
});

test("a run keeps its copy when a case is edited or deleted", async () => {
  const extra = await tc("Temporary case", "Closing", { expected: "Old text" });
  const r = (await act({ action: "testrun.start", pageId: planId, name: "Copy", suites: ["Closing"] })).id;
  const version = (await one<{ version: number }>("SELECT version FROM rows WHERE id=?", extra))!.version;
  await act({ action: "row.update", pageId: planId, rowId: extra, version, cells: { expected: "New text" } });
  const copy = (await testRunDetail(owner, planId, r)).cases.find((c) => c.rowId === extra)!;
  assert.equal(copy.snapshot.fields.find((f) => f.id === "expected")!.text, "Old text");
  await act({ action: "testrun.record", pageId: planId, runId: r, rowId: extra, status: "failed", defect: "https://x.test/3" });
  await act({ action: "row.delete", pageId: planId, rowId: extra });
  const report = (await testRunDetail(owner, planId, r)).report;
  assert.deepEqual(report.problems.map((p) => p.title), ["Temporary case"]);
  const next = (await act({ action: "testrun.start", pageId: planId, name: "Copy 2", suites: ["Closing"] })).id;
  assert.equal((await testRunDetail(owner, planId, next)).cases.some((c) => c.rowId === extra), false);
  await act({ action: "testrun.delete", pageId: planId, runId: r });
  await act({ action: "testrun.delete", pageId: planId, runId: next });
});

test("a Last result property that was deleted is not recreated", async () => {
  const db = await database(planId);
  await act({ action: "database.update", pageId: planId, version: db.version, fields: db.fields.filter((f) => f.id !== "lastResult"), views: db.views });
  const r = (await act({ action: "testrun.start", pageId: planId, name: "No field", suites: ["Intake"] })).id;
  await act({ action: "testrun.record", pageId: planId, runId: r, rowId: c1, status: "passed" });
  assert.equal((await database(planId)).fields.some((f) => f.id === "lastResult"), false);
  await act({ action: "testrun.delete", pageId: planId, runId: r });
});

test("deleting the page for good removes its runs and results", async () => {
  const p = (await act({ action: "page.create", workspaceId: wid, spaceId: space, kind: "database", title: "Short-lived", databaseKind: "testplan" })).id as string;
  await act({ action: "row.create", pageId: p, cells: { title: "Only case" } });
  await act({ action: "testrun.start", pageId: p, name: "Once" });
  await run("DELETE FROM pages WHERE id=?", p);
  assert.equal((await all("SELECT 1 FROM test_runs WHERE page_id=?", p)).length, 0);
  assert.equal((await all("SELECT 1 FROM test_results WHERE page_id=?", p)).length, 0);
});

test("MCP: a read token lists runs and reads a report, but cannot record", async () => {
  const { handleMcpMessage } = await import("../lib/mcp");
  const { identityFromApiToken } = await import("../lib/api-tokens");
  const { token } = (await command(reader, { action: "token.create", name: "MCP read", scope: "read" })) as { token: string };
  const readToken = (await identityFromApiToken(`Bearer ${token}`))!;
  const r = (await act({ action: "testrun.start", pageId: planId, name: "MCP run", suites: ["Intake"] })).id as string;
  await act({ action: "testrun.record", pageId: planId, runId: r, rowId: c1, status: "failed", defect: "https://example.atlassian.net/browse/CH-9" });
  const call = async (name: string, args: Record<string, unknown>) => {
    const answer = (await handleMcpMessage(readToken, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as unknown as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    assert.equal(answer.result.isError ?? false, false, answer.result.content[0].text);
    return JSON.parse(answer.result.content[0].text);
  };
  const list = await call("list_test_runs", { pageId: planId });
  assert.ok(list.runs.some((x: { id: string }) => x.id === r));
  const report = await call("test_run_report", { pageId: planId, runId: r });
  assert.deepEqual(report.report.problems.map((p: { rowId: string }) => p.rowId), [c1]);
  assert.equal(report.cases, undefined);
  await assert.rejects(async () => await command(readToken, { action: "testrun.record", pageId: planId, runId: r, rowId: c2, status: "passed" }), (e: any) => e.status === 403);
  await act({ action: "testrun.delete", pageId: planId, runId: r });
});
