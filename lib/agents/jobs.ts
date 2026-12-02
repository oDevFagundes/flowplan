// Background agent runs (openspec add-agents design §8, task 8.1): the step
// kind agent.run on the workflow queue (lib/workflows/queue.ts). Schedules
// (task 8.2), and later mention replies and the workflow step, queue a job;
// a worker claims it with a lease and a fencing token like a workflow step,
// checks the person it runs as through the workflow runner's rules
// (lib/workflows/runner.ts), mints the run token as that person, starts the
// run on personal-agents and follows its events until done.
//
// The job's run_id is fixed when it is queued. It is the run's id in
// agent_runs and the idempotency key on personal-agents (POST /runs answers
// 200 for a runId it knows), so a retry after a lost lease or a dropped
// answer never starts a second run. While following, the worker stores the
// last event id and the answer so far with its lease; a worker that takes
// the job up after a lost lease resumes with Last-Event-ID from there.
// Ask-first tools leave suggestions waiting (lib/agents/guard.ts); at the
// end of an unattended run with waiting suggestions the agent's editors are
// notified.
import { randomUUID } from "node:crypto";
import { all, id, one, run, sql } from "../db";
import { instanceId } from "../cluster/config";
import { HttpError } from "../auth";
import { aiGate } from "../ai/resolve";
import { AI_REASON_TEXT } from "../ai/features";
import { AiQuotaError, requireQuota } from "../ai/quota";
import { memberRole, pageRole, spaceRole } from "../permissions";
import { runnerIdentity } from "../workflows/runner";
import { opsNotify } from "../workflows/notices";
import { backoff, LEASE_MS } from "../workflows/engine";
import type { Identity, Page, Space } from "../types";
import { loadAgent, mayUseAgent, ownerProblem, pauseAgentUnattended, type OwnerProblem } from "./store";
import { mintRunToken } from "./run-tokens";
import { runModel, runStatus, startRun, type RunStatus } from "./runtime";
import { finishRun, followRun } from "./follower";
import { contextDescription, withSkills } from "./runs";
import { isTestJob } from "./workflow-step";
import type { Agent, AgentTrigger } from "./types";

export type AgentJobRow = {
  id: string;
  page_id: string;
  run_id: string;
  trigger: AgentTrigger;
  acting_user_id: string | null;
  task: string;
  source: string;
  status: string;
  attempt: number;
  due_at: number;
  lease_until: number;
  lease_token: string | null;
  claimed_by: string | null;
  started: number;
  last_event: number;
  answer: string;
};
// Runs without a person in the conversation: their suggestions wait for an
// editor of the agent (lib/agents/suggestions.ts), who is notified.
const UNATTENDED = new Set<AgentTrigger>(["schedule", "workflow"]);
// Attempts for errors that may pass (personal-agents unreachable, busy).
const MAX_ATTEMPTS = 5;
const COLUMNS = "id,page_id,run_id,trigger,acting_user_id,task,source,status,attempt,due_at,lease_until,lease_token,claimed_by,started,last_event,answer";

// Queues an agent run. With a dedupe key (a schedule's slot, a comment and
// its edit version) a second call queues nothing and answers null.
export async function enqueueAgentRun(input: {
  pageId: string;
  trigger: AgentTrigger;
  actingUserId: string | null;
  task: string;
  dedupeKey?: string | null;
  source?: Record<string, unknown>;
  dueAt?: number;
}): Promise<{ jobId: string; runId: string } | null> {
  const jobId = id(),
    runId = id(),
    now = Date.now();
  const inserted = await run(
    "INSERT INTO agent_jobs(id,page_id,run_id,trigger,acting_user_id,task,source,dedupe_key,status,due_at,created_at) VALUES(?,?,?,?,?,?,?,?,'queued',?,?) ON CONFLICT DO NOTHING",
    jobId,
    input.pageId,
    runId,
    input.trigger,
    input.actingUserId,
    input.task,
    JSON.stringify(input.source ?? {}),
    input.dedupeKey ?? null,
    input.dueAt ?? now,
    now,
  );
  if (!inserted.changes) return null;
  const { wakeAfterCommit } = await import("../workflows/queue");
  wakeAfterCommit();
  return { jobId, runId };
}

// ---- The queue's side (lib/workflows/queue.ts) ----

export async function claimAgentJobs(limit: number, now = Date.now()): Promise<AgentJobRow[]> {
  if (limit < 1) return [];
  const lock = sql.name === "postgres" ? " FOR UPDATE SKIP LOCKED" : "";
  return await all<AgentJobRow>(
    `UPDATE agent_jobs SET status='running',lease_token=?,lease_until=?,claimed_by=?
      WHERE id IN (SELECT id FROM agent_jobs WHERE status='queued' AND due_at<=? ORDER BY due_at LIMIT ${Math.floor(limit)}${lock})
      RETURNING ${COLUMNS}`,
    randomUUID(),
    now + LEASE_MS,
    instanceId(),
    now,
  );
}
// Jobs whose lease ran out (a stopped or hung instance) go back into the
// queue soon: the run goes on at personal-agents, the next worker resumes it.
export async function sweepAgentJobs(now = Date.now()) {
  const expired = await all<{ id: string; attempt: number; lease_token: string }>("SELECT id,attempt,lease_token FROM agent_jobs WHERE status='running' AND lease_until<? LIMIT 500", now);
  let swept = 0;
  for (const j of expired)
    swept += (
      await run(
        "UPDATE agent_jobs SET status='queued',attempt=attempt+1,due_at=?,lease_token=NULL,lease_until=0,claimed_by=NULL WHERE id=? AND lease_token=? AND status='running' AND lease_until<?",
        now + backoff(Math.min(j.attempt, 4), true),
        j.id,
        j.lease_token,
        now,
      )
    ).changes;
  return swept;
}
// A stopping instance gives its jobs back (no attempt used).
export async function releaseAgentJobs() {
  return (await run("UPDATE agent_jobs SET status='queued',lease_token=NULL,lease_until=0,claimed_by=NULL WHERE status='running' AND claimed_by=?", instanceId())).changes;
}
export async function agentJobsDue(now = Date.now()) {
  return !!(await one("SELECT 1 FROM agent_jobs WHERE status='queued' AND due_at<=? LIMIT 1", now));
}

// ---- Running a job ----

class LeaseLost extends Error {}

export async function executeAgentJob(job: AgentJobRow): Promise<void> {
  // The lease, renewed; false once another worker owns the job.
  const renew = async () => !!(await run("UPDATE agent_jobs SET lease_until=? WHERE id=? AND lease_token=? AND status='running'", Date.now() + LEASE_MS, job.id, job.lease_token)).changes;
  const end = async (status: "done" | "failed" | "cancelled", error: string | null = null) => {
    const ended = await run("UPDATE agent_jobs SET status=?,error=?,finished_at=?,lease_token=NULL,lease_until=0 WHERE id=? AND lease_token=?", status, error?.slice(0, 500) ?? null, Date.now(), job.id, job.lease_token);
    // A workflow step waits for this job: it goes on now (task 11.1).
    if (ended.changes && job.trigger === "workflow") {
      const { wakeWorkflowStep } = await import("./workflow-step");
      await wakeWorkflowStep(job.source);
    }
  };
  let release = () => {};
  try {
    const page = await one<Page>("SELECT * FROM pages WHERE id=?", job.page_id);
    const agent = page ? await loadAgent(page.id) : undefined;
    if (!job.started) {
      if (!page || !agent || page.deleted_at) return await end("cancelled", "The agent no longer exists.");
      // A paused agent's schedule and mentions stop (agent-pages "Pause").
      if (agent.status !== "active") return await end("cancelled", "The agent is not active.");
      // A workflow step: "As a workflow step" must still be on.
      if (job.trigger === "workflow" && !agent.triggers.workflow) return await end("cancelled", "The agent no longer works as a workflow step.");
      const runner = await jobRunner(job, page, agent);
      if (!runner) return await end("cancelled", "The person it runs as may not run it.");
      // A mention: the trigger, the page in the context and the AI's access, again.
      if (job.trigger === "mention") {
        const { mentionStillAllowed } = await import("./mentions");
        if (!(await mentionStillAllowed(runner, page, agent, JSON.parse(job.source || "{}")))) return await end("cancelled", "The mention is no longer allowed.");
      }
      const reason = await aiGate(runner, "agents", { workspaceId: page.workspace_id });
      if (reason) return await failBeforeStart(job, page, agent, runner, AI_REASON_TEXT[reason][1], end);
      const model = await runModel(agent.model);
      try {
        const grant = await requireQuota(runner, { feature: "agents", model, tokensIn: Math.ceil((job.task.length + agent.instructions.length) / 4) + 2000, tokensOut: 2048 });
        release = grant.release;
        if (grant.model) {
          release();
          release = () => {};
          return await failBeforeStart(job, page, agent, runner, "The AI quota is used up.", end);
        }
      } catch (e) {
        if (e instanceof AiQuotaError) return await failBeforeStart(job, page, agent, runner, e.message, end);
        throw e;
      }
      await startJobRun(job, page, agent, runner, model);
      if (!(await run("UPDATE agent_jobs SET started=1,lease_until=? WHERE id=? AND lease_token=? AND status='running'", Date.now() + LEASE_MS, job.id, job.lease_token)).changes) throw new LeaseLost();
    }
    const finished = await followJob(job, renew);
    if (finished === null) return; // the lease is lost: the next worker resumes
    // A workflow's test run changes nothing and notifies nobody: its
    // suggestions are in the step's output.
    if (finished && page && agent && UNATTENDED.has(job.trigger) && !(job.trigger === "workflow" && isTestJob(job.source))) await notifyWaiting(job.run_id, page, agent);
    // A mention's reply, once per run – also when another worker stored the
    // end of the run (finished false).
    if (job.trigger === "mention") {
      const { postMentionReply } = await import("./mentions");
      await postMentionReply(job.run_id, JSON.parse(job.source || "{}"));
    }
    await end("done");
  } catch (error) {
    if (error instanceof LeaseLost) return;
    await jobFailed(job, error, end).catch((e) => console.error("Agent job failed", e));
  } finally {
    release();
  }
}

// The person a job runs as, checked before the run starts (design §5): for
// a schedule the agent's owner, who must still edit the agent's space – if
// not, the agent is paused and the space's owners are told (spec
// agent-triggers "Owner lost access"); for the other triggers the person
// who started it, who must still be allowed to use the agent.
async function jobRunner(job: AgentJobRow, page: Page, agent: Agent): Promise<Identity | null> {
  if (job.trigger === "schedule") {
    if (!agent.triggers.schedule) return null;
    const { owner, problem } = await ownerProblem(agent, page);
    if (problem || !owner) {
      if (problem) await pauseForOwner(page, agent, problem);
      return null;
    }
    // The owner now (an agent handed over on activation runs as its new owner).
    if (owner.id !== job.acting_user_id) await run("UPDATE agent_jobs SET acting_user_id=? WHERE id=?", owner.id, job.id);
    return owner;
  }
  const runner = await runnerIdentity(job.acting_user_id);
  if (!runner) return null;
  return (await mayUseAgent(runner, page, agent)).ok ? runner : null;
}

// Records the run (its conversation holds the task and, at done, the
// answer, so Activity shows both), mints the run token as the person and
// starts the run with the job's run id. A retry finds the run recorded
// and personal-agents answers 200 for the id it knows: nothing starts twice.
async function startJobRun(job: AgentJobRow, page: Page, agent: Agent, runner: Identity, model: string) {
  const runId = job.run_id;
  const recorded = await one<{ conversation_id: string | null }>("SELECT conversation_id FROM agent_runs WHERE id=?", runId);
  if (!recorded) {
    const now = Date.now();
    const conversationId = id();
    const title = job.trigger === "schedule" ? `⏰ ${job.task}` : job.task;
    await run("INSERT INTO agent_conversations(id,page_id,user_id,title,created_at,updated_at) VALUES(?,?,?,?,?,?)", conversationId, page.id, runner.id, title.replace(/\s+/g, " ").slice(0, 120), now, now);
    await run(
      "INSERT INTO agent_runs(id,page_id,conversation_id,trigger,acting_user_id,agent_version,model,status,started_at) VALUES(?,?,?,?,?,?,?,'running',?)",
      runId,
      page.id,
      conversationId,
      job.trigger,
      runner.id,
      agent.version,
      model,
      now,
    );
    await run("INSERT INTO agent_messages(id,conversation_id,role,content,run_id,created_at) VALUES(?,?,'user',?,?,?)", id(), conversationId, job.task, runId, now);
  } else {
    // Skills are loaded again below; their steps come first in the run.
    await run("DELETE FROM agent_steps WHERE run_id=? AND tool='load_skill'", runId);
  }
  const instructions = await withSkills(runner, runId, agent.instructions);
  const token = await mintRunToken({ runId, pageId: page.id, agentVersion: agent.version, actingUserId: runner.id, scope: "write", trigger: job.trigger });
  const trigger =
    job.trigger === "schedule"
      ? "a schedule, without a person in the conversation: Ask-first changes wait for an editor"
      : job.trigger === "workflow"
        ? isTestJob(job.source)
          ? "a step of a workflow's test run, without a person in the conversation: every change is only suggested"
          : "a workflow step, without a person in the conversation: Ask-first changes wait for an editor, the answer goes to the next steps"
        : job.trigger;
  await startRun({
    runId,
    agent: { id: page.id, version: agent.version, name: agent.name, instructions, model, maxSteps: agent.stepLimit },
    messages: [{ role: "user", content: job.task }],
    context: { trigger: job.trigger, description: contextDescription(agent, job.trigger, `Started by ${trigger}.`) },
    runToken: token,
  });
}

// Follows the run from where the job got to. true: this worker stored the
// end of the run; false: it was stored before; null: the lease was lost.
async function followJob(job: AgentJobRow, renew: () => Promise<boolean>): Promise<boolean | null> {
  const lost = new AbortController();
  const timer = setInterval(() => void renew().then((ok) => ok || lost.abort(), () => {}), Math.min(30_000, LEASE_MS / 3));
  timer.unref?.();
  try {
    let text = job.answer;
    let status: RunStatus | null | undefined;
    let tail: AbortSignal | undefined;
    if (job.last_event > 0) {
      // Resuming: personal-agents keeps a stream open after its last event,
      // so a run that ended is read only briefly for the events not seen.
      status = await runStatus(job.run_id);
      if (status && status.status !== "running") tail = AbortSignal.timeout(3000);
    }
    const result =
      status === null
        ? null
        : await followRun(job.run_id, {
            after: job.last_event,
            text,
            signal: tail ? AbortSignal.any([lost.signal, tail]) : lost.signal,
            onEvent: async (e) => {
              if (e.event.type === "text") text += e.event.text;
              const kept = await run(
                "UPDATE agent_jobs SET last_event=?,answer=?,lease_until=? WHERE id=? AND lease_token=? AND status='running' AND last_event<?",
                e.seq,
                text,
                Date.now() + LEASE_MS,
                job.id,
                job.lease_token,
                e.seq,
              );
              if (!kept.changes) lost.abort();
            },
          });
    if (lost.signal.aborted) return null;
    if (result && result.status !== "detached") return result.finished;
    // personal-agents forgot the run (null), or it ended with no event left
    // to read: the end from its status.
    const s = status ?? null;
    const done = s
      ? { type: "done" as const, status: (["done", "stopped", "limit", "error"].includes(s.status) ? s.status : "error") as "done" | "stopped" | "limit" | "error", steps: Number(s.steps) || 0, usage: s.usage ?? { inputTokens: 0, outputTokens: 0 }, error: s.error }
      : { type: "done" as const, status: "error" as const, steps: 0, usage: { inputTokens: 0, outputTokens: 0 }, error: "personal-agents no longer knows this run." };
    return await finishRun(job.run_id, done, result?.text ?? text, result?.last ?? job.last_event);
  } finally {
    clearInterval(timer);
  }
}

// A refusal before anything started (AI off for the person, quota used up):
// the run is recorded as failed, so Activity shows why.
async function failBeforeStart(job: AgentJobRow, page: Page, agent: Agent, runner: Identity, message: string, end: (status: "failed", error: string) => Promise<void>) {
  await run(
    "INSERT INTO agent_runs(id,page_id,trigger,acting_user_id,agent_version,model,status,started_at,finished_at,error) VALUES(?,?,?,?,?,'','error',?,?,?) ON CONFLICT DO NOTHING",
    job.run_id,
    page.id,
    job.trigger,
    runner.id,
    agent.version,
    Date.now(),
    Date.now(),
    message.slice(0, 500),
  );
  await end("failed", message);
}

// Errors that may pass (personal-agents unreachable or busy, the database)
// are tried again with a backoff; others end the run with the error.
async function jobFailed(job: AgentJobRow, error: unknown, end: (status: "failed", error: string) => Promise<void>) {
  const status = error instanceof HttpError ? error.status : 0;
  const transient = !status || status === 503 || status === 429;
  const message = String((error as Error)?.message || error).slice(0, 500);
  if (transient && job.attempt + 1 < MAX_ATTEMPTS) {
    await run(
      "UPDATE agent_jobs SET status='queued',attempt=attempt+1,due_at=?,error=?,lease_token=NULL,lease_until=0,claimed_by=NULL WHERE id=? AND lease_token=? AND status='running'",
      Date.now() + backoff(job.attempt, false),
      message,
      job.id,
      job.lease_token,
    );
    return;
  }
  if (await one("SELECT 1 FROM agent_runs WHERE id=? AND status='running'", job.run_id))
    await finishRun(job.run_id, { type: "done", status: "error", steps: 0, usage: { inputTokens: 0, outputTokens: 0 }, error: message }, job.answer, job.last_event);
  await end("failed", message);
}

// ---- Notifications ----

// The agent's editors: its owner and the members who may edit its page.
async function agentEditors(page: Page, agent: Agent) {
  const people = [agent.ownerId];
  for (const m of await all<{ user_id: string; role: string }>("SELECT user_id,role FROM members WHERE workspace_id=? AND role<>'viewer' LIMIT 500", page.workspace_id)) {
    const role = await pageRole({ id: m.user_id, groups: [], isAdmin: false } as unknown as Identity, page);
    if (role === "editor" || role === "owner") people.push(m.user_id);
  }
  return people;
}

// Suggestions of an unattended run wait in the Activity tab (spec
// agent-triggers "Ask first without a person").
async function notifyWaiting(runId: string, page: Page, agent: Agent) {
  const waiting = Number((await one<{ n: number }>("SELECT COUNT(*) n FROM agent_suggestions WHERE run_id=? AND state='open'", runId))?.n ?? 0);
  if (!waiting) return 0;
  return await opsNotify(await agentEditors(page, agent), page.id, (tr) =>
    waiting === 1
      ? tr(`Agent „${agent.name}“: Ein Vorschlag wartet im Tab Aktivität.`, `Agent “${agent.name}”: one suggestion is waiting in the Activity tab.`)
      : tr(`Agent „${agent.name}“: ${waiting} Vorschläge warten im Tab Aktivität.`, `Agent “${agent.name}”: ${waiting} suggestions are waiting in the Activity tab.`),
  );
}

// The owner lost access: the agent is paused (its schedule stops) and the
// space's owners are told, once – a paused agent is not paused again.
export async function pauseForOwner(page: Page, agent: Agent, problem: OwnerProblem) {
  const why = problem.kind === "gone" ? "the owner no longer exists or is disabled" : `the owner ${problem.ownerName} lost edit access to the space`;
  if (!(await pauseAgentUnattended(page.id, why))) return 0;
  const space = await one<Space>("SELECT * FROM spaces WHERE id=?", page.space_id);
  const owners: string[] = [];
  if (space)
    for (const m of await all<{ user_id: string }>("SELECT user_id FROM members WHERE workspace_id=? LIMIT 500", page.workspace_id)) {
      const who = { id: m.user_id, groups: [], isAdmin: false } as unknown as Identity;
      if ((await memberRole(who, page.workspace_id)) && (await spaceRole(who, space)) === "owner") owners.push(m.user_id);
    }
  const name = agent.name,
    owner = problem.ownerName ?? "";
  return await opsNotify(owners, page.id, (tr) =>
    problem.kind === "gone"
      ? tr(
          `Agent „${name}“ wurde pausiert: Seine Besitzerin oder seinen Besitzer gibt es nicht mehr, oder das Konto ist deaktiviert. Der Zeitplan läuft wieder, sobald ihn jemand mit Bearbeitungsrechten aktiviert – diese Person wird dann Besitzerin oder Besitzer.`,
          `Agent “${name}” was paused: its owner no longer exists or their account is disabled. Its schedule runs again once someone with edit rights activates it; that person becomes its owner.`,
        )
      : tr(
          `Agent „${name}“ wurde pausiert: ${owner}, die Besitzerin oder der Besitzer, hat keine Bearbeitungsrechte im Bereich mehr. Der Zeitplan läuft wieder, sobald ihn jemand mit Bearbeitungsrechten aktiviert – diese Person wird dann Besitzerin oder Besitzer.`,
          `Agent “${name}” was paused: its owner ${owner} no longer has edit access to the space. Its schedule runs again once someone with edit rights activates it; that person becomes its owner.`,
        ),
  );
}
