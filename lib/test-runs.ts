// Test runs (openspec/changes/add-test-plans): a test plan is a database
// whose records are test cases (lib/database-setup.ts testPlanSetup). A run
// keeps a copy of each case it includes, taken when it starts, and one
// result per case; completing it saves the totals (as sprints keep their
// velocity, lib/sprints.ts). The tables: lib/db.ts migrateTestRuns.
//
// Last result: an ordinary select property (fixed id "lastResult") that
// this module writes after a result changes – the latest run's result for
// the case, chosen by the option's position (TEST_RESULT_ORDER), so a
// renamed or translated option keeps working. Written like sprint.complete
// writes its property: straight into the row, without automations.
import { z } from "zod";
import { all, audit, id, one, run, nowText } from "./db";
import { HttpError } from "./auth";
import { requirePage } from "./permissions";
import { hiddenRowIds } from "./row-access";
import { requireUnlocked } from "./journal-extras";
import { cellText } from "./cell-text";
import { TEST_AUTOMATION_ORDER, TEST_PLAN_FIELDS, TEST_RESULT_ORDER, testPlanSetup } from "./database-setup";
import { ct } from "./content-locale";
import { ticketId } from "./ticket-ids";
import { matchTests } from "./test-match";
import type { ImportedTest } from "./test-import";
import type { Field, Identity, Page } from "./types";

export const TEST_STATUSES = ["passed", "failed", "blocked", "skipped"] as const;
export type TestStatus = (typeof TEST_STATUSES)[number];
export const TEST_ENVIRONMENTS = ["", "DEV", "TST", "ACC", "PRD"] as const;
export const MAX_RUN_CASES = 2000;
export const AUTOMATION_FILTERS = ["all", "manual", "automated"] as const;
export type AutomationFilter = (typeof AUTOMATION_FILTERS)[number];

// How a case is tested, by its Automation option's position; empty, an
// unknown option or no Automation property count as Manual.
export function automationOf(fields: Field[], cells: Record<string, unknown>): (typeof TEST_AUTOMATION_ORDER)[number] {
  const field = fields.find((f) => f.id === TEST_PLAN_FIELDS.automation && f.type === "select");
  const at = field?.options?.indexOf(cellText(cells[field.id])) ?? -1;
  return at >= 0 && at < TEST_AUTOMATION_ORDER.length ? TEST_AUTOMATION_ORDER[at] : "manual";
}
// Whether a case belongs in a run started with this filter.
export function inAutomationFilter(filter: AutomationFilter, how: (typeof TEST_AUTOMATION_ORDER)[number]) {
  return filter === "all" || how === "both" || how === filter;
}

// What a run keeps of a case: its title and suite, and every property as
// text in the order of the database (relations as the linked records'
// titles), so Execute and the report never need the live record.
export type CaseSnapshot = {
  title: string;
  suite: string;
  fields: { id: string; name: string; type: Field["type"]; text: string; links?: { id: string; title: string }[] }[];
};
export type RunRow = {
  id: string;
  page_id: string;
  workspace_id: string;
  name: string;
  build: string;
  env: string;
  tester_id: string | null;
  state: "active" | "completed";
  suites: string;
  totals: string | null;
  started_at: number;
  completed_at: number | null;
  created_by: string | null;
  version: number;
  // Where the run came from (test-plans-automation): manual, ci, pipeline.
  source?: string;
  pipeline?: string | null;
};
type ResultRow = {
  source?: string;
  attempts?: number;
  automation_ref?: string | null;
  run_id: string;
  row_id: string;
  position: number;
  snapshot: string;
  status: TestStatus | null;
  actual: string;
  defect: string;
  recorded_by: string | null;
  recorded_at: number | null;
  version: number;
};
export type Counts = Record<TestStatus | "notrun", number>;

const fieldsOf = async (pageId: string) => JSON.parse((await one<{ fields: string }>("SELECT fields FROM databases WHERE page_id=?", pageId))?.fields || "[]") as Field[];
const emptyCounts = (): Counts => ({ passed: 0, failed: 0, blocked: 0, skipped: 0, notrun: 0 });
export function countResults(statuses: (TestStatus | null)[]): Counts {
  const c = emptyCounts();
  for (const s of statuses) c[s || "notrun"]++;
  return c;
}
// Passed ÷ (Passed + Failed + Blocked); skipped and not run are left out.
export function passRate(c: Counts): number | null {
  const judged = c.passed + c.failed + c.blocked;
  return judged ? Math.round((c.passed / judged) * 100) : null;
}
const isProblem = (s: TestStatus | null) => s === "failed" || s === "blocked";

// The Requirement relation of a new test plan (page.create).
// The plan is created without the Requirement relation (a relation needs a
// target); with a requirements database it is added before the link.
export async function setRequirementPage(pageId: string, target: string) {
  const fields = await fieldsOf(pageId);
  const existing = fields.find((f) => f.id === TEST_PLAN_FIELDS.requirement);
  if (existing) {
    if (existing.type !== "relation") return;
    existing.relationPage = target;
  } else {
    const field = testPlanSetup(ct, target).fields.find((f) => f.id === TEST_PLAN_FIELDS.requirement)!;
    const at = fields.findIndex((f) => f.id === TEST_PLAN_FIELDS.link);
    fields.splice(at < 0 ? fields.length : at, 0, field);
  }
  await run("UPDATE databases SET fields=?,version=version+1 WHERE page_id=?", JSON.stringify(fields), pageId);
}

async function findRun(page: Page, runId: unknown) {
  const r = await one<RunRow>("SELECT * FROM test_runs WHERE id=? AND page_id=?", z.string().max(60).parse(runId), page.id);
  if (!r) throw new HttpError(404, "Testlauf nicht gefunden.");
  return r;
}
// Completes a run: cases without a result count as Not run, the totals and
// the completion time are kept, and results can no longer change.
async function closeRun(runId: string) {
  const statuses = await all<{ status: TestStatus | null }>("SELECT status FROM test_results WHERE run_id=?", runId);
  const totals = countResults(statuses.map((s) => s.status));
  await run("UPDATE test_runs SET state='completed',totals=?,completed_at=?,version=version+1 WHERE id=?", JSON.stringify(totals), Date.now(), runId);
  return totals;
}
const activeRun = (r: RunRow) => {
  if (r.state !== "active") throw new HttpError(409, "Dieser Testlauf ist abgeschlossen.");
};

// The titles of linked records the person may read, per relation target.
async function relationTitles(user: Identity, fields: Field[], rows: { cells: Record<string, unknown> }[]) {
  const titles = new Map<string, Map<string, string>>();
  for (const f of fields) {
    if (f.type !== "relation" || !f.relationPage || titles.has(f.relationPage)) continue;
    const wanted = new Set(rows.flatMap((r) => (Array.isArray(r.cells[f.id]) ? (r.cells[f.id] as string[]) : [])));
    const found = new Map<string, string>();
    titles.set(f.relationPage, found);
    if (!wanted.size) continue;
    try {
      const target = await requirePage(user, f.relationPage);
      const hidden = await hiddenRowIds(user, target);
      const targetFields = await fieldsOf(target.id);
      for (const r of await all<{ id: string; cells: string }>("SELECT id,cells FROM rows WHERE page_id=?", target.id))
        if (wanted.has(r.id) && !hidden.has(r.id)) found.set(r.id, cellText((JSON.parse(r.cells) as Record<string, unknown>)[titleFieldId(targetFields)]) || "");
    } catch {
      // Not readable for this person: the copy keeps no titles.
    }
  }
  return titles;
}

// A record's title: the "title" property, else the first that is not the ID.
const titleFieldId = (fields: Field[]) => (fields.find((f) => f.id === "title") || fields.find((f) => f.type !== "id"))?.id || "title";

function snapshotOf(fields: Field[], cells: Record<string, unknown>, titles: Map<string, Map<string, string>>, names: Map<string, string>, number?: number | null): CaseSnapshot {
  const suite = fields.find((f) => f.id === TEST_PLAN_FIELDS.suite);
  return {
    title: cellText(cells[titleFieldId(fields)]),
    suite: suite ? cellText(cells[suite.id]) : "",
    fields: fields.map((f) => {
      const value = cells[f.id];
      if (f.type === "relation") {
        const ids = Array.isArray(value) ? (value as string[]) : [];
        const known = titles.get(f.relationPage || "") || new Map<string, string>();
        const links = ids.filter((x) => known.has(x)).map((x) => ({ id: x, title: known.get(x) || "" }));
        return { id: f.id, name: f.name, type: f.type, text: links.map((l) => l.title).join(", "), links };
      }
      // The case ID as it is now (TC-12): the record's number with the prefix.
      if (f.type === "id") return { id: f.id, name: f.name, type: f.type, text: ticketId(f, number) };
      if (f.type === "person") {
        const ids = Array.isArray(value) ? (value as string[]) : typeof value === "string" && value ? [value] : [];
        return { id: f.id, name: f.name, type: f.type, text: ids.map((x) => names.get(x) || "").filter(Boolean).join(", ") };
      }
      return { id: f.id, name: f.name, type: f.type, text: cellText(value) };
    }),
  };
}

// Last result of these cases: the newest run's result for each, or "Not run".
export async function syncLastResult(pageId: string, rowIds: string[], userId: string | null) {
  if (!rowIds.length) return;
  const fields = await fieldsOf(pageId);
  const field = fields.find((f) => f.id === TEST_PLAN_FIELDS.lastResult);
  if (!field || field.type !== "select" || (field.options?.length || 0) < TEST_RESULT_ORDER.length) return;
  for (const rowId of new Set(rowIds)) {
    const latest = await one<{ status: TestStatus }>(
      "SELECT r.status FROM test_results r JOIN test_runs t ON t.id=r.run_id WHERE r.page_id=? AND r.row_id=? AND r.status IS NOT NULL ORDER BY t.started_at DESC,t.id DESC LIMIT 1",
      pageId,
      rowId,
    );
    const option = field.options![TEST_RESULT_ORDER.indexOf(latest?.status || "notrun")];
    const row = await one<{ cells: string }>("SELECT cells FROM rows WHERE id=? AND page_id=?", rowId, pageId);
    if (!row) continue;
    const cells = JSON.parse(row.cells) as Record<string, unknown>;
    if (cells[field.id] === option) continue;
    cells[field.id] = option;
    await run("UPDATE rows SET cells=?,version=version+1,updated_at=?,updated_by=? WHERE id=?", JSON.stringify(cells), nowText(), userId, rowId);
  }
}

const startInput = z.object({
  name: z.string().trim().min(1).max(120),
  build: z.string().trim().max(80).default(""),
  env: z.enum(TEST_ENVIRONMENTS).default(""),
  testerId: z.string().max(60).optional(),
  // Option names of Suite; "" is "No suite". Missing: every suite.
  suites: z.array(z.string().max(200)).max(500).optional(),
  // Manual cases (Manual, Both, empty), automated ones (Automated, Both) or all.
  automation: z.enum(AUTOMATION_FILTERS).default("all"),
});

export type StartInput = z.infer<typeof startInput>;
export const parseStartInput = (b: unknown) => startInput.parse(b);
export type RunPipeline = { name?: string; url?: string; provider?: string; state?: "starting" | "waiting" | "received" | "error"; error?: string; unmatched?: string[] };

// A new run of the plan's visible cases (testrun.start, and the import with
// `only` the matched cases and source "ci").
export async function startRun(
  user: Identity,
  page: Page,
  input: StartInput,
  options: { only?: Set<string>; source?: "manual" | "ci" | "pipeline"; pipeline?: RunPipeline } = {},
) {
  const tester = input.testerId || user.id;
  if (!(await one("SELECT 1 FROM members WHERE workspace_id=? AND user_id=?", page.workspace_id, tester)))
    throw new HttpError(400, "Diese Person ist kein Mitglied des Arbeitsbereichs.");
  const fields = await fieldsOf(page.id);
  const suiteField = fields.find((f) => f.id === TEST_PLAN_FIELDS.suite);
  const order = suiteField?.options || [];
  const hidden = await hiddenRowIds(user, page);
  const chosen = input.suites ? new Set(input.suites) : null;
  const rows = (await all<{ id: string; cells: string; position: number | null; number: number | null }>("SELECT id,cells,position,number FROM rows WHERE page_id=? ORDER BY position,created_at", page.id))
    .filter((r) => !hidden.has(r.id))
    .map((r, i) => ({ id: r.id, cells: JSON.parse(r.cells) as Record<string, unknown>, number: r.number, i }))
    .map((r) => ({ ...r, suite: suiteField ? cellText(r.cells[suiteField.id]) : "" }))
    .filter((r) => !chosen || chosen.has(r.suite))
    .filter((r) => inAutomationFilter(input.automation, automationOf(fields, r.cells)))
    .filter((r) => !options.only || options.only.has(r.id));
  if (!rows.length) throw new HttpError(400, "Wähle mindestens eine Suite mit Testfällen.");
  if (rows.length > MAX_RUN_CASES) throw new HttpError(400, "Ein Testlauf kann höchstens 2.000 Testfälle enthalten.");
  const rank = (suite: string) => {
    const at = order.indexOf(suite);
    return at < 0 ? order.length + (suite ? 0 : 1) : at;
  };
  rows.sort((a, c) => rank(a.suite) - rank(c.suite) || a.i - c.i);
  const titles = await relationTitles(user, fields, rows);
  const people = fields.some((f) => f.type === "person")
    ? new Map((await all<{ id: string; name: string }>("SELECT u.id,u.name FROM users u JOIN members m ON m.user_id=u.id WHERE m.workspace_id=?", page.workspace_id)).map((u) => [u.id, u.name]))
    : new Map<string, string>();
  // Started after every earlier run of the plan, also within one millisecond.
  const last = await one<{ at: number | null }>("SELECT MAX(started_at) AS at FROM test_runs WHERE page_id=?", page.id);
  const startedAt = Math.max(Date.now(), Number(last?.at ?? 0) + 1);
  const runId = id();
  await run(
    "INSERT INTO test_runs(id,workspace_id,page_id,name,build,env,tester_id,state,suites,started_at,created_by,source,pipeline) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
    runId,
    page.workspace_id,
    page.id,
    input.name,
    input.build,
    input.env,
    tester,
    "active",
    JSON.stringify(input.suites ?? null),
    startedAt,
    user.id,
    options.source || "manual",
    options.pipeline ? JSON.stringify(options.pipeline) : null,
  );
  let position = 0;
  for (const r of rows)
    await run(
      "INSERT INTO test_results(run_id,page_id,row_id,position,snapshot) VALUES(?,?,?,?,?)",
      runId,
      page.id,
      r.id,
      position++,
      JSON.stringify(snapshotOf(fields, r.cells, titles, people, r.number)),
    );
  await audit(user.id, "testrun.start", page.id, `${input.name} (${rows.length})`);
  return { id: runId, cases: rows.length };
}

export async function testRunCommand(user: Identity, page: Page, action: string, b: Record<string, unknown>) {
  if (action === "testrun.start") return await startRun(user, page, startInput.parse(b));
  if (action === "testrun.record") {
    const r = await findRun(page, b.runId);
    activeRun(r);
    const input = z
      .object({
        rowId: z.string().max(60),
        status: z.enum(TEST_STATUSES),
        actual: z.string().max(10_000).default(""),
        defect: z.union([z.literal(""), z.string().trim().url().max(2000)]).default(""),
        version: z.number().int().optional(),
      })
      .parse(b);
    if (input.status === "failed" && !input.defect) throw new HttpError(400, "Für ein fehlgeschlagenes Ergebnis brauchst du einen Link zum Fehler.");
    const current = await one<ResultRow>("SELECT * FROM test_results WHERE run_id=? AND row_id=?", r.id, input.rowId);
    if (!current) throw new HttpError(404, "Dieser Testfall gehört nicht zum Testlauf.");
    if (input.version !== undefined && input.version !== current.version)
      throw new HttpError(409, "Das Ergebnis wurde inzwischen geändert. Bitte neu laden.");
    const at = Date.now();
    await run(
      "UPDATE test_results SET status=?,actual=?,defect=?,recorded_by=?,recorded_at=?,source='manual',attempts=1,automation_ref=NULL,version=version+1 WHERE run_id=? AND row_id=?",
      input.status,
      input.actual,
      input.defect,
      user.id,
      at,
      r.id,
      input.rowId,
    );
    await syncLastResult(page.id, [input.rowId], user.id);
    return { rowId: input.rowId, status: input.status, recordedAt: at, recordedBy: user.id, version: current.version + 1 };
  }
  if (action === "testrun.complete") {
    const r = await findRun(page, b.runId);
    activeRun(r);
    const totals = await closeRun(r.id);
    await audit(user.id, "testrun.complete", page.id, r.name);
    return { id: r.id, totals };
  }
  if (action === "testrun.reopen") {
    const r = await findRun(page, b.runId);
    if (r.state !== "completed") throw new HttpError(409, "Dieser Testlauf läuft noch.");
    await run("UPDATE test_runs SET state='active',totals=NULL,completed_at=NULL,version=version+1 WHERE id=?", r.id);
    await audit(user.id, "testrun.reopen", page.id, r.name);
    return { id: r.id };
  }
  if (action === "testrun.update") {
    const r = await findRun(page, b.runId);
    const input = startInput.pick({ name: true, build: true, env: true }).partial().parse(b);
    await run(
      "UPDATE test_runs SET name=?,build=?,env=?,version=version+1 WHERE id=?",
      input.name ?? r.name,
      input.build ?? r.build,
      input.env ?? r.env,
      r.id,
    );
    return { id: r.id };
  }
  if (action === "testrun.delete") {
    const r = await findRun(page, b.runId);
    const rowIds = (await all<{ row_id: string }>("SELECT row_id FROM test_results WHERE run_id=? AND status IS NOT NULL", r.id)).map((x) => x.row_id);
    await run("DELETE FROM test_results WHERE run_id=?", r.id);
    await run("DELETE FROM test_runs WHERE id=?", r.id);
    await syncLastResult(page.id, rowIds, user.id);
    await audit(user.id, "testrun.delete", page.id, r.name);
    return { ok: true };
  }
  throw new HttpError(400, "Unbekannte Aktion.");
}

// ---- Reading (GET /api/test-runs, /api/test-run; MCP) ----

async function readablePlan(user: Identity, pageId: string) {
  const page = await requirePage(user, pageId);
  await requireUnlocked(user, page);
  if (page.kind !== "database") throw new HttpError(400, "Keine Datenbank.");
  return page;
}
async function namesOf(ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return new Map<string, string>();
  const rows = await all<{ id: string; name: string }>(`SELECT id,name FROM users WHERE id IN (${wanted.map(() => "?").join(",")})`, ...wanted);
  return new Map(rows.map((u) => [u.id, u.name]));
}
function runOut(r: RunRow, names: Map<string, string>, counts: Counts, cases: number) {
  return {
    id: r.id,
    name: r.name,
    build: r.build,
    env: r.env,
    state: r.state,
    tester: r.tester_id ? { id: r.tester_id, name: names.get(r.tester_id) || "" } : null,
    suites: (JSON.parse(r.suites || "null") as string[] | null) ?? null,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    counts,
    cases,
    passRate: passRate(counts),
    // manual, ci (imported) or pipeline (started from Flowplan), with the
    // pipeline's name, job link, state and the tests that matched no case.
    source: r.source || "manual",
    pipeline: r.pipeline ? (JSON.parse(r.pipeline) as RunPipeline) : null,
  };
}

// The suites a run can be started with and their cases, counted here so the
// Start run dialog does not depend on the records the browser has loaded:
// the Suite options in order, then values only records use, "No suite"
// last; records hidden from the person are not counted.
async function suiteCounts(user: Identity, page: Page) {
  const fields = await fieldsOf(page.id);
  const suiteField = fields.find((f) => f.id === TEST_PLAN_FIELDS.suite);
  const hidden = await hiddenRowIds(user, page);
  type Count = { count: number; manual: number; automated: number };
  const counts = new Map<string, Count>((suiteField?.options || []).map((o) => [o, { count: 0, manual: 0, automated: 0 }]));
  for (const r of await all<{ id: string; cells: string }>("SELECT id,cells FROM rows WHERE page_id=? ORDER BY position,created_at", page.id)) {
    if (hidden.has(r.id)) continue;
    const cells = JSON.parse(r.cells) as Record<string, unknown>;
    const suite = suiteField ? cellText(cells[suiteField.id]) : "";
    const how = automationOf(fields, cells);
    const c = counts.get(suite) || { count: 0, manual: 0, automated: 0 };
    c.count++;
    if (inAutomationFilter("manual", how)) c.manual++;
    if (inAutomationFilter("automated", how)) c.automated++;
    counts.set(suite, c);
  }
  const noSuite = counts.get("");
  counts.delete("");
  const list = [...counts].map(([name, c]) => ({ name, ...c }));
  return noSuite ? [...list, { name: "", ...noSuite }] : list;
}

export async function testRunList(user: Identity, pageId: string) {
  const page = await readablePlan(user, pageId);
  const runs = await all<RunRow>("SELECT * FROM test_runs WHERE page_id=? ORDER BY started_at DESC,id DESC", page.id);
  const live = await all<{ run_id: string; status: TestStatus | null; n: number }>(
    "SELECT r.run_id,r.status,COUNT(*) AS n FROM test_results r JOIN test_runs t ON t.id=r.run_id WHERE t.page_id=? GROUP BY r.run_id,r.status",
    page.id,
  );
  const names = await namesOf(runs.map((r) => r.tester_id));
  return {
    suites: await suiteCounts(user, page),
    runs: runs.map((r) => {
      const counts = r.totals ? ({ ...emptyCounts(), ...JSON.parse(r.totals) } as Counts) : emptyCounts();
      if (!r.totals) for (const x of live.filter((x) => x.run_id === r.id)) counts[x.status || "notrun"] += Number(x.n);
      return runOut(r, names, counts, Object.values(counts).reduce((a, n) => a + n, 0));
    }),
  };
}

type CaseOut = {
  rowId: string;
  position: number;
  snapshot: CaseSnapshot;
  status: TestStatus | null;
  actual: string;
  defect: string;
  recordedBy: { id: string; name: string } | null;
  recordedAt: number | null;
  version: number;
  // Who recorded it: a person ("manual") or a pipeline ("ci").
  source: "manual" | "ci";
  // Imported: the attempts, flaky (failed, then passed) and the tests behind it.
  attempts: number;
  flaky: boolean;
  tests: string[];
};

// One run with its cases and its report. Cases hidden from the reader by
// record permissions are left out, also from the report.
export async function testRunDetail(user: Identity, pageId: string, runId: string) {
  const page = await readablePlan(user, pageId);
  const r = await findRun(page, runId);
  const hidden = await hiddenRowIds(user, page);
  const rows = (await all<ResultRow>("SELECT * FROM test_results WHERE run_id=? ORDER BY position", r.id)).filter((x) => !hidden.has(x.row_id));
  const names = await namesOf([r.tester_id, ...rows.map((x) => x.recorded_by)]);
  const cases: CaseOut[] = rows.map((x) => ({
    rowId: x.row_id,
    position: x.position,
    snapshot: JSON.parse(x.snapshot) as CaseSnapshot,
    status: x.status,
    actual: x.actual,
    defect: x.defect,
    recordedBy: x.recorded_by ? { id: x.recorded_by, name: names.get(x.recorded_by) || "" } : null,
    recordedAt: x.recorded_at,
    version: x.version,
    source: x.source === "ci" ? "ci" : "manual",
    attempts: x.attempts || 1,
    flaky: x.source === "ci" && x.status === "passed" && (x.attempts || 1) > 1,
    tests: x.automation_ref ? x.automation_ref.split("\n").filter(Boolean) : [],
  }));
  const counts = countResults(cases.map((c) => c.status));
  // The run before this one (by start), for what changed since.
  const previous = await one<RunRow>(
    "SELECT * FROM test_runs WHERE page_id=? AND (started_at<? OR (started_at=? AND id<?)) ORDER BY started_at DESC,id DESC LIMIT 1",
    page.id,
    r.started_at,
    r.started_at,
    r.id,
  );
  let comparison: { id: string; name: string; fixed: { rowId: string; title: string }[]; newFailures: { rowId: string; title: string }[] } | null = null;
  if (previous) {
    const before = new Map(
      (await all<{ row_id: string; status: TestStatus | null }>("SELECT row_id,status FROM test_results WHERE run_id=?", previous.id)).map((x) => [x.row_id, x.status]),
    );
    comparison = {
      id: previous.id,
      name: previous.name,
      fixed: cases.filter((c) => isProblem(before.get(c.rowId) ?? null) && c.status === "passed").map((c) => ({ rowId: c.rowId, title: c.snapshot.title })),
      newFailures: cases.filter((c) => before.get(c.rowId) === "passed" && isProblem(c.status)).map((c) => ({ rowId: c.rowId, title: c.snapshot.title })),
    };
  }
  const suites: { name: string; counts: Counts }[] = [];
  for (const c of cases) {
    let s = suites.find((x) => x.name === c.snapshot.suite);
    if (!s) suites.push((s = { name: c.snapshot.suite, counts: emptyCounts() }));
    s.counts[c.status || "notrun"]++;
  }
  const requirement = (c: CaseOut) => c.snapshot.fields.find((f) => f.id === TEST_PLAN_FIELDS.requirement)?.links || [];
  const link = (c: CaseOut) => c.snapshot.fields.find((f) => f.id === TEST_PLAN_FIELDS.link)?.text || "";
  return {
    run: runOut(r, names, counts, cases.length),
    cases,
    report: {
      counts,
      executed: cases.length - counts.notrun,
      total: cases.length,
      passRate: passRate(counts),
      problems: cases
        .filter((c) => isProblem(c.status))
        .sort((a, c) => (a.status === "failed" ? 0 : 1) - (c.status === "failed" ? 0 : 1) || a.position - c.position)
        .map((c) => ({ rowId: c.rowId, title: c.snapshot.title, status: c.status, actual: c.actual, defect: c.defect, requirement: requirement(c), link: link(c) })),
      comparison,
      suites,
      // Passed only on a retry, and the tests of the last import no case matched.
      flaky: cases.filter((c) => c.flaky).map((c) => ({ rowId: c.rowId, title: c.snapshot.title, attempts: c.attempts })),
      unmatched: (r.pipeline ? (JSON.parse(r.pipeline) as RunPipeline).unmatched : undefined) || [],
      // How many results each source recorded.
      sources: { manual: cases.filter((c) => c.status && c.source === "manual").length, ci: cases.filter((c) => c.status && c.source === "ci").length },
    },
  };
}

// ---- Import from a pipeline (openspec test-plans-automation, design §5) ----

// Nothing in the report matched a case: refused, with the names seen.
export class NothingMatched extends HttpError {
  constructor(public names: string[]) {
    super(400, "Kein Test im Bericht passt zu einem Testfall dieses Plans.");
  }
}

const importInput = z.object({
  runId: z.string().max(60).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  build: z.string().trim().max(80).default(""),
  env: z
    .string()
    .trim()
    .toUpperCase()
    .default("")
    .transform((v) => ((TEST_ENVIRONMENTS as readonly string[]).includes(v) ? (v as (typeof TEST_ENVIRONMENTS)[number]) : "")),
  // The pipeline job: the defect link of failed cases.
  job: z.union([z.literal(""), z.string().trim().url().max(2000)]).default(""),
  pipeline: z.string().trim().max(120).default(""),
  dryRun: z.boolean().default(false),
  // Complete the run after recording. Unset: yes for a run the import
  // creates and for a run started for the pipeline (Run automated tests);
  // no for a run a tester started. false keeps it open for further reports
  // (e.g. sharded jobs), true closes any run.
  complete: z.boolean().optional(),
});
export type ImportInput = z.input<typeof importInput>;

// The plan's cases as the matcher needs them (visible to the person only).
async function matchCases(user: Identity, page: Page) {
  const fields = await fieldsOf(page.id);
  const hidden = await hiddenRowIds(user, page);
  const rows = (await all<{ id: string; cells: string; number: number | null }>("SELECT id,cells,number FROM rows WHERE page_id=? ORDER BY position,created_at", page.id)).filter(
    (r) => !hidden.has(r.id),
  );
  const parsed = rows.map((r) => ({ ...r, cells: JSON.parse(r.cells) as Record<string, unknown> }));
  return {
    fields,
    prefix: fields.find((f) => f.type === "id")?.prefix || null,
    rows: parsed,
    cases: parsed.map((r) => ({ rowId: r.id, number: r.number, automationId: cellText(r.cells[TEST_PLAN_FIELDS.automationId]) })),
  };
}

const MAX_NAMES = 50;

// Records a report's results: into the open run `runId`, or into a new run
// of the matched cases marked CI. With dryRun only the matching is answered
// (nothing is written), including the Automated cases no test reported on.
export async function importResults(user: Identity, page: Page, tests: ImportedTest[], raw: ImportInput) {
  const input = importInput.parse(raw);
  const plan = await matchCases(user, page);
  const { results, unmatched } = matchTests(tests, plan.cases, plan.prefix);
  const matchedIds = new Set(results.map((r) => r.rowId));
  const caseId = (rowId: string) => {
    const row = plan.rows.find((r) => r.id === rowId);
    const field = plan.fields.find((f) => f.type === "id");
    return field && row ? ticketId(field, row.number) : "";
  };
  const titleOf = (rowId: string) => cellText(plan.rows.find((r) => r.id === rowId)?.cells[titleFieldId(plan.fields)]);
  if (input.dryRun)
    return {
      dryRun: true,
      matched: results.map((r) => ({ rowId: r.rowId, caseId: caseId(r.rowId), title: titleOf(r.rowId), status: r.status, tests: r.tests })),
      unmatched: unmatched.slice(0, MAX_NAMES),
      unmatchedCount: unmatched.length,
      // Automated (or Both) cases that no test reported on.
      missing: plan.rows
        .filter((r) => automationOf(plan.fields, r.cells) !== "manual" && !matchedIds.has(r.id))
        .map((r) => ({ rowId: r.id, caseId: caseId(r.id), title: titleOf(r.id) })),
    };
  if (!results.length) throw new NothingMatched(tests.map((t) => t.name).slice(0, MAX_NAMES));

  let runId: string;
  let notInRun: string[] = [];
  let complete: boolean;
  let runName: string;
  if (input.runId) {
    const r = await findRun(page, input.runId);
    activeRun(r);
    runId = r.id;
    runName = r.name;
    complete = input.complete ?? r.source === "pipeline";
    const inRun = new Set((await all<{ row_id: string }>("SELECT row_id FROM test_results WHERE run_id=?", r.id)).map((x) => x.row_id));
    notInRun = results.filter((x) => !inRun.has(x.rowId)).map((x) => caseId(x.rowId) || titleOf(x.rowId));
    const pipeline = r.pipeline ? (JSON.parse(r.pipeline) as RunPipeline) : null;
    // A pipeline started from Flowplan has now reported (lib/test-pipelines.ts).
    await run(
      "UPDATE test_runs SET pipeline=?,version=version+1 WHERE id=?",
      JSON.stringify({ ...(pipeline || {}), ...(input.pipeline ? { name: input.pipeline } : {}), ...(input.job ? { url: input.job } : {}), state: "received", unmatched: unmatched.slice(0, MAX_NAMES) }),
      r.id,
    );
  } else {
    const name = input.name || (input.pipeline ? `${input.pipeline}${input.build ? ` · ${input.build}` : ""}` : `CI ${new Date().toISOString().slice(0, 16).replace("T", " ")}`);
    const started = await startRun(
      user,
      page,
      { name, build: input.build, env: input.env, automation: "all" },
      { only: matchedIds, source: "ci", pipeline: { name: input.pipeline || undefined, url: input.job || undefined, unmatched: unmatched.slice(0, MAX_NAMES) } },
    );
    runId = started.id;
    runName = name;
    complete = input.complete ?? true;
  }
  const at = Date.now();
  const recorded: string[] = [];
  for (const x of results) {
    const actual =
      x.status === "failed" ? [x.message, x.details].filter(Boolean).join("\n\n").slice(0, 10_000) : x.message.slice(0, 10_000);
    const changed = await run(
      "UPDATE test_results SET status=?,actual=?,defect=?,recorded_by=?,recorded_at=?,source='ci',attempts=?,automation_ref=?,version=version+1 WHERE run_id=? AND row_id=?",
      x.status,
      actual,
      x.status === "failed" ? input.job : "",
      user.id,
      at,
      x.attempts,
      x.tests.join("\n").slice(0, 2000),
      runId,
      x.rowId,
    );
    if (changed.changes) recorded.push(x.rowId);
  }
  await syncLastResult(page.id, recorded, user.id);
  await audit(user.id, "testrun.import", page.id, `${recorded.length} results${input.pipeline ? ` · ${input.pipeline}` : ""}`);
  if (complete) {
    await closeRun(runId);
    await audit(user.id, "testrun.complete", page.id, runName);
  }
  const count = (s: string) => results.filter((x) => recorded.includes(x.rowId) && x.status === s).length;
  return {
    run: runId,
    state: complete ? "completed" : "active",
    recorded: recorded.length,
    passed: count("passed"),
    failed: count("failed"),
    skipped: count("skipped"),
    flaky: results.filter((x) => recorded.includes(x.rowId) && x.flaky).length,
    unmatched: unmatched.slice(0, MAX_NAMES),
    unmatchedCount: unmatched.length,
    notInRun,
  };
}

// ---- For AI clients (MCP list_test_cases, check_test_link) ----

// The plan's cases a person may read, with what an agent needs to write a
// test for each: the case ID to name, the steps and the expected output.
export async function testCaseList(user: Identity, pageId: string) {
  const page = await readablePlan(user, pageId);
  const plan = await matchCases(user, page);
  const field = plan.fields.find((f) => f.type === "id");
  const text = (cells: Record<string, unknown>, id: string) => cellText(cells[id]);
  const lastField = plan.fields.find((f) => f.id === TEST_PLAN_FIELDS.lastResult && f.type === "select");
  const last = (cells: Record<string, unknown>) => {
    const at = lastField?.options?.indexOf(cellText(cells[lastField.id])) ?? -1;
    // Never run, or a value Flowplan did not write: not run.
    return at >= 0 && at < TEST_RESULT_ORDER.length ? TEST_RESULT_ORDER[at] : "notrun";
  };
  return {
    prefix: plan.prefix,
    cases: plan.rows.map((r) => ({
      rowId: r.id,
      caseId: field ? ticketId(field, r.number) : "",
      title: text(r.cells, titleFieldId(plan.fields)),
      suite: text(r.cells, TEST_PLAN_FIELDS.suite),
      priority: text(r.cells, "priority"),
      preconditions: text(r.cells, "pre"),
      steps: text(r.cells, "steps"),
      expected: text(r.cells, "expected"),
      requirementLink: text(r.cells, TEST_PLAN_FIELDS.link),
      automation: automationOf(plan.fields, r.cells),
      automationId: text(r.cells, TEST_PLAN_FIELDS.automationId),
      lastResult: last(r.cells),
    })),
  };
}

// A report checked against the plan without writing anything (read access).
export async function checkTestLink(user: Identity, pageId: string, tests: ImportedTest[]) {
  const page = await readablePlan(user, pageId);
  return await importResults(user, page, tests, { dryRun: true });
}
