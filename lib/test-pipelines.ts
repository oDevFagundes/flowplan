// Starting a test plan's pipeline from Flowplan (openspec
// test-plans-automation, design §7): one GitHub Actions workflow or Azure
// Pipelines pipeline per plan, its access token sealed at rest
// (lib/secret-box.ts, bound to the page) and never returned. "Run
// automated tests" starts a run marked pipeline (testrun.trigger) and,
// after the commit, asks the provider to start the pipeline with the run's
// ID; the pipeline then sends its report into that run
// (POST /api/test-runs/import?run=…). The outcome is kept on the run:
// waiting with a link, or a short error code the page explains – never the
// provider's text with a token in it.
//
// Hosts: api.github.com, dev.azure.com and *.visualstudio.com always;
// GitHub Enterprise or Azure DevOps Server only when the administrator
// listed them (TEST_PIPELINE_ALLOWED_HOSTS, or ISSUE_SYNC_ALLOWED_HOSTS),
// internal addresses only with ISSUE_SYNC_ALLOW_PRIVATE=true.
import { z } from "zod";
import { audit, one, run, transaction } from "./db";
import { HttpError } from "./auth";
import { openSecret, sealSecret } from "./secret-box";
import { safeFetch } from "./safe-fetch";
import { requireTestPlan } from "./test-result-tokens";
import { requireModule } from "./instance-modules";
import type { Identity, Page } from "./types";
import type { RunPipeline } from "./test-runs";
import { testFileUrl } from "./test-script-links";

export type PipelineProvider = "github" | "azure";
const githubConfig = z.object({
  repo: z.string().trim().regex(/^[\w.-]+\/[\w.-]+$/, "Repository bitte als „besitzer/name“ angeben."),
  workflow: z.string().trim().regex(/^[\w.-]+\.ya?ml$|^\d+$/, "Workflow bitte als Dateiname (tests.yml) oder ID angeben."),
  branch: z.string().trim().min(1).max(200).default("main"),
  // GitHub Enterprise: the server's address; empty for github.com.
  host: z.string().trim().max(200).default(""),
});
const azureConfig = z.object({
  organization: z.string().trim().regex(/^[\w.-]{1,100}$/),
  project: z.string().trim().min(1).max(200),
  pipelineId: z.coerce.number().int().min(1),
  branch: z.string().trim().min(1).max(200).default("main"),
  // Azure DevOps Server: the collection's address; empty for dev.azure.com.
  host: z.string().trim().max(200).default(""),
});
export type GithubConfig = z.infer<typeof githubConfig>;
export type AzureConfig = z.infer<typeof azureConfig>;
type Connection = { page_id: string; provider: PipelineProvider; config: string; token: string; updated_at: number };

const aad = (pageId: string) => `test-pipeline:${pageId}`;
const allowedHosts = () =>
  [process.env.TEST_PIPELINE_ALLOWED_HOSTS, process.env.ISSUE_SYNC_ALLOWED_HOSTS]
    .join(",")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
const allowPrivate = () => process.env.ISSUE_SYNC_ALLOW_PRIVATE === "true";

// The API base of a connection, checked against the allowed hosts.
export function apiBase(provider: PipelineProvider, config: GithubConfig | AzureConfig) {
  const raw = config.host.trim();
  if (!raw) return provider === "github" ? "https://api.github.com" : "https://dev.azure.com";
  let url: URL;
  try {
    url = new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new HttpError(400, "Ungültige Adresse des Servers.");
  }
  const host = url.hostname.toLowerCase();
  const builtIn = provider === "github" ? host === "api.github.com" : host === "dev.azure.com" || host.endsWith(".visualstudio.com");
  if (!builtIn && !allowedHosts().includes(host) && !allowedHosts().includes(url.host.toLowerCase()))
    throw new HttpError(400, "Dieser Server ist für Pipelines nicht freigegeben (TEST_PIPELINE_ALLOWED_HOSTS).");
  if (url.protocol === "http:" && !allowPrivate()) throw new HttpError(400, "Nur HTTPS-Adressen sind erlaubt.");
  const path = url.pathname.replace(/\/+$/, "");
  // GitHub Enterprise answers its API under /api/v3.
  return provider === "github" && !builtIn ? `${url.origin}${path.endsWith("/api/v3") ? path : `${path}/api/v3`}` : `${url.origin}${path}`;
}

// The web page of the pipeline (for the run's link and the settings).
export function pipelineWebUrl(provider: PipelineProvider, config: GithubConfig | AzureConfig) {
  if (provider === "github") {
    const c = config as GithubConfig;
    const web = c.host ? apiBase("github", c).replace(/\/api\/v3$/, "") : "https://github.com";
    return `${web}/${c.repo}/actions/workflows/${c.workflow}`;
  }
  const c = config as AzureConfig;
  const base = apiBase("azure", c);
  return `${base}${c.host ? "" : `/${encodeURIComponent(c.organization)}`}/${encodeURIComponent(c.project)}/_build?definitionId=${c.pipelineId}`;
}

// The address of a file in the repository on the connected branch, with
// {path} for the file (lib/test-script-links.ts fills it in).
export function fileUrlTemplate(provider: PipelineProvider, config: GithubConfig | AzureConfig) {
  if (provider === "github") {
    const c = config as GithubConfig;
    const web = c.host ? apiBase("github", c).replace(/\/api\/v3$/, "") : "https://github.com";
    return `${web}/${c.repo}/blob/${encodeURIComponent(c.branch)}/{path}`;
  }
  const c = config as AzureConfig;
  const base = apiBase("azure", c);
  // The repository of an Azure pipeline is usually named like the project.
  return `${base}${c.host ? "" : `/${encodeURIComponent(c.organization)}`}/${encodeURIComponent(c.project)}/_git/${encodeURIComponent(c.project)}?path=/{path}&version=GB${encodeURIComponent(c.branch)}`;
}

// A test file in the repository, from an Automation ID that starts with
// its path ("tests/complaints.spec.ts › closes a complaint").
export function scriptLink(provider: PipelineProvider, config: GithubConfig | AzureConfig, automationId: string) {
  return testFileUrl(fileUrlTemplate(provider, config), automationId);
}

const parseConfig = (provider: PipelineProvider, raw: unknown) => (provider === "github" ? githubConfig.parse(raw) : azureConfig.parse(raw));

// The connection as the page may see it: never the token.
export async function pipelineSettings(user: Identity, pageId: string) {
  await requireTestPlan(user, pageId, false);
  const c = await one<Connection>("SELECT * FROM test_pipelines WHERE page_id=?", pageId);
  if (!c) return { connected: false as const };
  const config = JSON.parse(c.config) as GithubConfig | AzureConfig;
  return { connected: true as const, provider: c.provider, config, hasToken: !!c.token, updatedAt: c.updated_at, web: pipelineWebUrl(c.provider, config), fileUrl: fileUrlTemplate(c.provider, config) };
}

const connectInput = z.object({
  provider: z.enum(["github", "azure"]),
  config: z.record(z.string(), z.unknown()),
  // Empty keeps the stored token (changing only the branch …).
  token: z.string().trim().max(500).optional(),
});

export async function testPipelineCommand(user: Identity, page: Page, action: string, b: Record<string, unknown>) {
  await requireModule("testplans");
  await requireTestPlan(user, page.id);
  if (action === "testpipeline.disconnect") {
    const gone = await run("DELETE FROM test_pipelines WHERE page_id=?", page.id);
    if (gone.changes) await audit(user.id, "testpipeline.disconnect", page.id, "");
    return { connected: false };
  }
  const input = connectInput.parse(b);
  const config = parseConfig(input.provider, input.config);
  apiBase(input.provider, config);
  const before = await one<Connection>("SELECT * FROM test_pipelines WHERE page_id=?", page.id);
  const token = input.token ? sealSecret(input.token, aad(page.id)) : before && before.provider === input.provider ? before.token : "";
  if (!token) throw new HttpError(400, "Für die Pipeline fehlt ein Zugriffstoken.");
  const now = Date.now();
  await run(
    "INSERT INTO test_pipelines(page_id,provider,config,token,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(page_id) DO UPDATE SET provider=excluded.provider,config=excluded.config,token=excluded.token,updated_at=excluded.updated_at",
    page.id,
    input.provider,
    JSON.stringify(config),
    token,
    user.id,
    now,
    now,
  );
  const where = input.provider === "github" ? `${(config as GithubConfig).repo} ${(config as GithubConfig).workflow}` : `${(config as AzureConfig).organization}/${(config as AzureConfig).project} #${(config as AzureConfig).pipelineId}`;
  await audit(user.id, "testpipeline.connect", page.id, `${input.provider} ${where}`);
  return await pipelineSettings(user, page.id);
}

// ---- Starting the pipeline ----

type Send = typeof safeFetch;
let send: Send = safeFetch;
// Tests stub the provider (tests/test-pipelines.test.ts).
export function setPipelineTransport(fn: Send | null) {
  send = fn || safeFetch;
}

export type DispatchError = "token" | "notfound" | "inputs" | "network" | `status:${number}`;

// Asks the provider to start the plan's pipeline for this run. Outside any
// transaction (the call takes seconds); the result is written afterwards.
export async function dispatchPipeline(pageId: string, runId: string, environment: string): Promise<RunPipeline> {
  const c = await one<Connection>("SELECT * FROM test_pipelines WHERE page_id=?", pageId);
  if (!c) return { state: "error", error: "notconnected" };
  const config = JSON.parse(c.config) as GithubConfig | AzureConfig;
  const token = openSecret(c.token, aad(pageId));
  const web = pipelineWebUrl(c.provider, config);
  const base = apiBase(c.provider, config);
  let state: RunPipeline;
  try {
    if (c.provider === "github") {
      const g = config as GithubConfig;
      const answer = await send(`${base}/repos/${g.repo}/actions/workflows/${encodeURIComponent(g.workflow)}/dispatches`, {
        method: "POST",
        timeout: 15_000,
        allowPrivate: allowPrivate(),
        accept: "application/vnd.github+json",
        headers: { Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
        body: JSON.stringify({ ref: g.branch, inputs: { flowplan_run: runId, ...(environment ? { environment } : {}) } }),
      });
      state = answer.status === 204 || answer.status === 200 ? { provider: "github", state: "waiting", url: web } : { provider: "github", state: "error", error: errorCode(answer.status), url: web };
    } else {
      const a = config as AzureConfig;
      const project = `${base}${a.host ? "" : `/${encodeURIComponent(a.organization)}`}/${encodeURIComponent(a.project)}`;
      const answer = await send(`${project}/_apis/pipelines/${a.pipelineId}/runs?api-version=7.1`, {
        method: "POST",
        timeout: 15_000,
        allowPrivate: allowPrivate(),
        headers: { Authorization: `Basic ${Buffer.from(`:${token}`).toString("base64")}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          resources: { repositories: { self: { refName: a.branch.startsWith("refs/") ? a.branch : `refs/heads/${a.branch}` } } },
          templateParameters: { flowplan_run: runId, ...(environment ? { environment } : {}) },
        }),
      });
      if (answer.status === 200 || answer.status === 201) {
        let href = web;
        try {
          const link = (JSON.parse(answer.body) as { _links?: { web?: { href?: string } } })._links?.web?.href;
          if (link && /^https:\/\//.test(link)) href = link;
        } catch {}
        state = { provider: "azure", state: "waiting", url: href };
      } else state = { provider: "azure", state: "error", error: errorCode(answer.status), url: web };
    }
  } catch {
    state = { provider: c.provider, state: "error", error: "network", url: web };
  }
  return state;
}

function errorCode(status: number): DispatchError {
  if (status === 401 || status === 403 || status === 203) return "token";
  if (status === 404) return "notfound";
  if (status === 422 || status === 400) return "inputs";
  return `status:${status}`;
}

// After testrun.trigger committed: start the pipeline and keep the outcome
// on the run (unless results arrived already).
export async function dispatchAndRecord(pageId: string, runId: string, environment: string, actor: Identity) {
  const outcome = await dispatchPipeline(pageId, runId, environment);
  await transaction(async () => {
    const current = await one<{ pipeline: string | null }>("SELECT pipeline FROM test_runs WHERE id=? AND page_id=?", runId, pageId);
    if (!current) return;
    const before = current.pipeline ? (JSON.parse(current.pipeline) as RunPipeline) : {};
    if (before.state === "received") return;
    await run("UPDATE test_runs SET pipeline=?,version=version+1 WHERE id=?", JSON.stringify({ ...before, ...outcome }), runId);
    await audit(actor.id, "testrun.trigger", pageId, outcome.state === "error" ? `error ${outcome.error}` : "started");
  }, actor);
  return outcome;
}
