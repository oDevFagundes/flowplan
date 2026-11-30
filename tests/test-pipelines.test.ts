// A test plan's pipeline (openspec test-plans-automation, lib/test-pipelines.ts):
// connecting GitHub Actions and Azure Pipelines with a sealed token, the
// allowed hosts, starting the pipeline for a run (stubbed provider), its
// errors without the token, Try again, the import that marks it received,
// and the links to test files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../lib/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-test-pipelines-"));
process.env.APP_URL = "https://flowplan.example.test";
const { id, run, one, all } = await import("../lib/db");
const { command, bootstrap } = await import("../lib/api");
const { createWorkspace } = await import("../lib/seed");
const { pipelineSettings, setPipelineTransport, scriptLink } = await import("../lib/test-pipelines");
const { testRunDetail } = await import("../lib/test-runs");

async function user(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@test.invalid`);
  return { id: uid, name, email: `${name}@test.invalid`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await user("owner");
const reader = await user("reader");
const wid = await createWorkspace(owner.id, "CI");
await run("INSERT INTO members VALUES(?,?,?)", wid, reader.id, "viewer");
const space = (await bootstrap(owner, wid)).spaces[0].id;
const act = async (body: Record<string, unknown>, who: Identity = owner): Promise<any> => await command(who, body);
const plan = (await act({ action: "page.create", workspaceId: wid, spaceId: space, kind: "database", title: "Pipeline plan", databaseKind: "testplan" })).id as string;
const prefix = ((await act({ action: "row.create", pageId: plan, cells: { title: "One", suite: "Suite 1" } })) && (await one<{ fields: string }>("SELECT fields FROM databases WHERE page_id=?", plan)))!;
const casePrefix = (JSON.parse(prefix.fields) as { id: string; prefix?: string }[]).find((f) => f.id === "key")!.prefix!;
const GH_TOKEN = "github_pat_11ABCDEF0123456789_secretsecretsecret";
const AZ_TOKEN = "azdopat0123456789abcdefsecret";

type Call = { url: string; method?: string; headers?: Record<string, string>; body?: string };
const calls: Call[] = [];
let reply = { status: 204, body: "" };
setPipelineTransport((async (url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
  calls.push({ url, method: options.method, headers: options.headers, body: options.body });
  return { url, status: reply.status, type: "application/json", body: reply.body, data: Buffer.from(reply.body), headers: {} };
}) as never);

test("connect GitHub and Azure: the token is sealed and never shown; hosts are checked; readers may not; disconnect forgets it", async () => {
  await assert.rejects(async () => await act({ action: "testpipeline.connect", pageId: plan, provider: "github", config: { repo: "acme/app", workflow: "tests.yml" }, token: GH_TOKEN }, reader), (e: any) => e.status === 403);
  await assert.rejects(async () => await act({ action: "testpipeline.connect", pageId: plan, provider: "github", config: { repo: "not a repo", workflow: "tests.yml" }, token: GH_TOKEN }));
  await assert.rejects(
    async () => await act({ action: "testpipeline.connect", pageId: plan, provider: "github", config: { repo: "acme/app", workflow: "tests.yml", host: "git.internal.example" }, token: GH_TOKEN }),
    /nicht freigegeben/,
  );
  const gh = await act({ action: "testpipeline.connect", pageId: plan, provider: "github", config: { repo: "acme/app", workflow: "tests.yml", branch: "main" }, token: GH_TOKEN });
  assert.deepEqual([gh.connected, gh.provider, gh.hasToken, gh.web], [true, "github", true, "https://github.com/acme/app/actions/workflows/tests.yml"]);
  assert.ok(!JSON.stringify(gh).includes(GH_TOKEN));
  const stored = await one<{ token: string }>("SELECT token FROM test_pipelines WHERE page_id=?", plan);
  assert.ok(stored!.token && !stored!.token.includes(GH_TOKEN));
  // A reader sees the connection, not the token.
  const seen = await pipelineSettings(reader, plan);
  assert.equal(seen.connected, true);
  assert.ok(!JSON.stringify(seen).includes(GH_TOKEN));
  // Changing the branch keeps the token.
  await act({ action: "testpipeline.connect", pageId: plan, provider: "github", config: { repo: "acme/app", workflow: "tests.yml", branch: "release" } });
  assert.equal(((await pipelineSettings(owner, plan)) as { config: { branch: string } }).config.branch, "release");
  // An allowed GitHub Enterprise server.
  process.env.TEST_PIPELINE_ALLOWED_HOSTS = "git.internal.example";
  try {
    const ghe = await act({ action: "testpipeline.connect", pageId: plan, provider: "github", config: { repo: "acme/app", workflow: "tests.yml", host: "git.internal.example" }, token: GH_TOKEN });
    assert.equal(ghe.web, "https://git.internal.example/acme/app/actions/workflows/tests.yml");
  } finally {
    delete process.env.TEST_PIPELINE_ALLOWED_HOSTS;
  }
  // Audit entries name the pipeline, never the token.
  const audits = await all<{ detail: string }>("SELECT detail FROM audit WHERE action LIKE 'testpipeline.%' AND resource_id=?", plan);
  assert.ok(audits.length >= 3);
  assert.ok(audits.every((a) => !a.detail.includes(GH_TOKEN)));
  await act({ action: "testpipeline.disconnect", pageId: plan });
  assert.equal(await one("SELECT 1 FROM test_pipelines WHERE page_id=?", plan), undefined);
  assert.equal((await pipelineSettings(owner, plan)).connected, false);
});

test("Run automated tests on GitHub: the dispatch, the waiting run, an import marks it received", async () => {
  await act({ action: "testpipeline.connect", pageId: plan, provider: "github", config: { repo: "acme/app", workflow: "tests.yml", branch: "main" }, token: GH_TOKEN });
  calls.length = 0;
  reply = { status: 204, body: "" };
  const started = await act({ action: "testrun.trigger", pageId: plan, name: "Nightly from Flowplan", env: "TST" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.github.com/repos/acme/app/actions/workflows/tests.yml/dispatches");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers!.Authorization, `Bearer ${GH_TOKEN}`);
  assert.deepEqual(JSON.parse(calls[0].body!), { ref: "main", inputs: { flowplan_run: started.id, environment: "TST" } });
  let detail = await testRunDetail(owner, plan, started.id);
  assert.equal(detail.run.source, "pipeline");
  assert.deepEqual([detail.run.pipeline?.state, detail.run.pipeline?.url], ["waiting", "https://github.com/acme/app/actions/workflows/tests.yml"]);

  // The pipeline reports into the run.
  const { POST } = await import("../app/api/test-runs/import/handler");
  const { token } = await act({ action: "token.create", name: "CI", scope: "testresults", pageId: plan });
  const number = (await one<{ number: number }>("SELECT number FROM rows WHERE page_id=? LIMIT 1", plan))!.number;
  const response = await POST(
    new Request(`https://flowplan.example.test/api/test-runs/import?page=${plan}&run=${started.id}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: `<testsuite><testcase classname="a.spec.ts" name="${casePrefix}-${number} one"/></testsuite>`,
    }),
  );
  assert.equal(response.status, 200);
  detail = await testRunDetail(owner, plan, started.id);
  assert.equal(detail.run.pipeline?.state, "received");
  assert.equal(detail.cases[0].status, "passed");
  // The run started for the pipeline is completed once its results arrive.
  assert.equal(detail.run.state, "completed");
});

test("Azure: the run request with Basic auth and the pipeline's own link; a refused token is kept as a code without the token; Try again", async () => {
  await act({ action: "testpipeline.connect", pageId: plan, provider: "azure", config: { organization: "contoso", project: "Complaints", pipelineId: 42, branch: "main" }, token: AZ_TOKEN });
  calls.length = 0;
  reply = { status: 200, body: JSON.stringify({ id: 7, _links: { web: { href: "https://dev.azure.com/contoso/Complaints/_build/results?buildId=7" } } }) };
  const started = await act({ action: "testrun.trigger", pageId: plan, name: "Azure run", env: "ACC" });
  assert.equal(calls[0].url, "https://dev.azure.com/contoso/Complaints/_apis/pipelines/42/runs?api-version=7.1");
  assert.equal(calls[0].headers!.Authorization, `Basic ${Buffer.from(`:${AZ_TOKEN}`).toString("base64")}`);
  assert.deepEqual(JSON.parse(calls[0].body!), { resources: { repositories: { self: { refName: "refs/heads/main" } } }, templateParameters: { flowplan_run: started.id, environment: "ACC" } });
  assert.equal((await testRunDetail(owner, plan, started.id)).run.pipeline?.url, "https://dev.azure.com/contoso/Complaints/_build/results?buildId=7");

  // Refused: the run stays, with a short code and no token anywhere.
  reply = { status: 401, body: `{"message":"TF400813: The user is not authorized. token ${AZ_TOKEN}"}` };
  const refused = await act({ action: "testrun.trigger", pageId: plan, name: "Refused" });
  const stored = await one<{ pipeline: string; state: string }>("SELECT pipeline,state FROM test_runs WHERE id=?", refused.id);
  assert.equal(stored!.state, "active");
  assert.deepEqual([JSON.parse(stored!.pipeline).state, JSON.parse(stored!.pipeline).error], ["error", "token"]);
  assert.ok(!stored!.pipeline.includes(AZ_TOKEN));
  // Try again: the provider is asked again for the same run.
  reply = { status: 200, body: "{}" };
  calls.length = 0;
  await act({ action: "testrun.trigger", pageId: plan, runId: refused.id });
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].body!).templateParameters.flowplan_run, refused.id);
  assert.equal(JSON.parse((await one<{ pipeline: string }>("SELECT pipeline FROM test_runs WHERE id=?", refused.id))!.pipeline).state, "waiting");
  // A network failure, and no connection at all.
  setPipelineTransport((async () => {
    throw new Error("ECONNRESET");
  }) as never);
  const offline = await act({ action: "testrun.trigger", pageId: plan, name: "Offline" });
  assert.equal(JSON.parse((await one<{ pipeline: string }>("SELECT pipeline FROM test_runs WHERE id=?", offline.id))!.pipeline).error, "network");
  await act({ action: "testpipeline.disconnect", pageId: plan });
  await assert.rejects(async () => await act({ action: "testrun.trigger", pageId: plan, name: "No pipeline" }), /keine Pipeline/);
  // Readers may not start it.
  await assert.rejects(async () => await act({ action: "testrun.trigger", pageId: plan, name: "Reader" }, reader), (e: any) => e.status === 403);
});

test("links to the test file of a case on GitHub and Azure", () => {
  const gh = { repo: "acme/app", workflow: "tests.yml", branch: "main", host: "" };
  assert.equal(scriptLink("github", gh, "tests/complaints.spec.ts › closes a complaint"), "https://github.com/acme/app/blob/main/tests/complaints.spec.ts");
  assert.equal(scriptLink("github", gh, "tests/test_complaints.py › test_reopen"), "https://github.com/acme/app/blob/main/tests/test_complaints.py");
  assert.equal(scriptLink("github", gh, "just a name"), null);
  const az = { organization: "contoso", project: "Complaints", pipelineId: 42, branch: "main", host: "" };
  assert.equal(scriptLink("azure", az, "e2e/close.cy.ts › closes"), "https://dev.azure.com/contoso/Complaints/_git/Complaints?path=/e2e/close.cy.ts&version=GBmain");
});
