// Runs of a test plan going along with the page (openspec add-test-plans,
// task 5.1): duplicating the page (page.duplicate) and the workspace
// archive (lib/archive.ts, through lib/archive-extras.ts). A page made from
// a template starts without runs: those paths never call this.
//
// Results of records the person cannot read stay behind, because their
// saved copy would show the record. A case deleted before the copy keeps
// its saved copy under a new record id, so it can never point at a record
// of another page (Last result only writes rows of its own page anyway).
import { z } from "zod";
import { all, id, run } from "./db";
import { TEST_STATUSES, countResults, type RunRow, type TestStatus } from "./test-runs";

const MAX_ARCHIVE_RUNS = 1000;
const MAX_ARCHIVE_RESULTS = 2000;

const snapshotSchema = z.object({
  title: z.string().max(2000),
  suite: z.string().max(500).default(""),
  fields: z
    .array(
      z.object({
        id: z.string().max(500),
        name: z.string().max(500),
        type: z.string().max(40),
        text: z.string().max(100_000),
        links: z.array(z.object({ id: z.string().max(100), title: z.string().max(2000) })).max(500).optional(),
      }),
    )
    .max(300),
});
const personRef = z.string().max(100).nullable().default(null);
export const testRunsArchiveSchema = z
  .array(
    z.object({
      name: z.string().min(1).max(120),
      build: z.string().max(80).default(""),
      env: z.string().max(10).default(""),
      tester: personRef,
      createdBy: personRef,
      state: z.enum(["active", "completed"]),
      // null: every suite (as test_runs.suites stores it).
      suites: z.array(z.string().max(500)).max(500).nullable().default(null),
      startedAt: z.number().int().min(0),
      completedAt: z.number().int().min(0).nullable().default(null),
      results: z
        .array(
          z.object({
            row: z.string().max(100),
            position: z.number().int().min(0),
            snapshot: snapshotSchema,
            status: z.enum(TEST_STATUSES).nullable(),
            actual: z.string().max(10_000).default(""),
            defect: z.string().max(2000).default(""),
            recordedBy: personRef,
            recordedAt: z.number().int().min(0).nullable().default(null),
          }),
        )
        .max(MAX_ARCHIVE_RESULTS),
    }),
  )
  .max(MAX_ARCHIVE_RUNS);
export type TestRunsArchive = z.infer<typeof testRunsArchiveSchema>;

type ResultRow = {
  row_id: string;
  position: number;
  snapshot: string;
  status: TestStatus | null;
  actual: string;
  defect: string;
  recorded_by: string | null;
  recorded_at: number | null;
};

// Results that may leave the page: a visible record's, or a deleted case's.
async function portableResults(pageId: string, runId: string, visibleRows: Set<string>) {
  const existing = new Set((await all<{ id: string }>("SELECT id FROM rows WHERE page_id=?", pageId)).map((r) => r.id));
  return (await all<ResultRow>("SELECT row_id,position,snapshot,status,actual,defect,recorded_by,recorded_at FROM test_results WHERE run_id=? ORDER BY position", runId)).filter(
    (x) => visibleRows.has(x.row_id) || !existing.has(x.row_id),
  );
}

export async function exportTestRuns(pageId: string, visibleRows: Set<string>): Promise<TestRunsArchive> {
  const runs = await all<RunRow>("SELECT * FROM test_runs WHERE page_id=? ORDER BY started_at,id", pageId);
  const out: TestRunsArchive = [];
  for (const r of runs.slice(-MAX_ARCHIVE_RUNS))
    out.push({
      name: r.name,
      build: r.build,
      env: r.env,
      tester: r.tester_id,
      createdBy: r.created_by,
      state: r.state,
      suites: JSON.parse(r.suites || "null"),
      startedAt: r.started_at,
      completedAt: r.completed_at,
      results: (await portableResults(pageId, r.id, visibleRows)).map((x) => ({
        row: x.row_id,
        position: x.position,
        snapshot: JSON.parse(x.snapshot),
        status: x.status,
        actual: x.actual,
        defect: x.defect,
        recordedBy: x.recorded_by,
        recordedAt: x.recorded_at,
      })),
    });
  return out;
}

// Writes runs into a new page. `rows` maps the source's record ids to the
// copy's; `person` maps a person (an outsider becomes null).
async function writeRuns(
  pageId: string,
  workspaceId: string,
  runs: TestRunsArchive,
  rows: Map<string, string>,
  person: (value: string | null) => string | null,
) {
  const fresh = new Map<string, string>();
  const target = (row: string) => {
    if (rows.has(row)) return rows.get(row)!;
    if (!fresh.has(row)) fresh.set(row, id());
    return fresh.get(row)!;
  };
  for (const r of runs) {
    const runId = id();
    const results = r.results.filter((x, i, list) => list.findIndex((y) => y.row === x.row) === i);
    const totals = r.state === "completed" ? JSON.stringify(countResults(results.map((x) => x.status))) : null;
    await run(
      "INSERT INTO test_runs(id,workspace_id,page_id,name,build,env,tester_id,state,suites,totals,started_at,completed_at,created_by,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1)",
      runId,
      workspaceId,
      pageId,
      r.name,
      r.build,
      r.env,
      person(r.tester),
      r.state,
      JSON.stringify(r.suites),
      totals,
      r.startedAt,
      r.state === "completed" ? (r.completedAt ?? r.startedAt) : null,
      person(r.createdBy),
    );
    for (const x of results)
      await run(
        "INSERT INTO test_results(run_id,page_id,row_id,position,snapshot,status,actual,defect,recorded_by,recorded_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,1)",
        runId,
        pageId,
        target(x.row),
        x.position,
        JSON.stringify(x.snapshot),
        x.status,
        x.actual,
        x.defect,
        person(x.recordedBy),
        x.recordedAt,
      );
  }
}

async function memberCheck(workspaceId: string) {
  const members = new Set((await all<{ user_id: string }>("SELECT user_id FROM members WHERE workspace_id=?", workspaceId)).map((m) => m.user_id));
  return members;
}

// page.duplicate: the copy gets the same runs and results under new ids.
export async function copyTestRuns(
  sourcePageId: string,
  targetPageId: string,
  workspaceId: string,
  rows: Map<string, string>,
  visibleRows: Set<string>,
) {
  const runs = await exportTestRuns(sourcePageId, visibleRows);
  if (!runs.length) return;
  const members = await memberCheck(workspaceId);
  await writeRuns(targetPageId, workspaceId, runs, rows, (value) => (value && members.has(value) ? value : null));
}

// Archive import: people who are not members of the workspace are dropped
// (the run shows no tester); the exporter of a foreign archive becomes the
// importer, as with the other references (lib/archive.ts `person`).
export async function importTestRuns(
  pageId: string,
  workspaceId: string,
  raw: unknown,
  ctx: { rows: Map<string, string>; members: Set<string>; person: (value: string) => string },
) {
  if (raw === undefined) return;
  const parsed = testRunsArchiveSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.length) return;
  const members = await memberCheck(workspaceId);
  await writeRuns(pageId, workspaceId, parsed.data, ctx.rows, (value) => {
    if (!value) return null;
    const mapped = ctx.person(value);
    return members.has(mapped) ? mapped : null;
  });
}
