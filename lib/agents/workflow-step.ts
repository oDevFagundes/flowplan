// The workflow step "Ask agent" (node ai.agent, openspec add-agents task
// 11.1, design §8, §9; spec agent-triggers "Workflow step"): the agent's side.
// The node (lib/workflows/nodes/ai.ts) queues a background run of trigger
// "workflow" as the person the workflow runs as (lib/agents/jobs.ts) and
// waits; when the job ends, the waiting step is woken and reads the run's
// answer, suggestions and changes from here. Test and dry runs of the
// workflow mark the job `test`: the MCP guard (lib/agents/guard.ts) then
// treats the agent's change tools as Ask first, so nothing changes.
import { all, one, run } from "../db";
import type { Identity, Page } from "../types";
import { loadAgent, mayUseAgent } from "./store";
import type { Agent } from "./types";

// What a job of a workflow step keeps in agent_jobs.source.
export type WorkflowJobSource = { workflowStepId: string; workflowRunId: string; workflowPageId: string; test: boolean };

export type WorkflowAgentProblem = "unknown" | "inactive" | "trigger" | "access";

// Whether `runner` may give this agent a task from a workflow of `workspaceId`.
export async function workflowAgent(runner: Identity | null, agentPageId: string, workspaceId: string): Promise<{ page: Page; agent: Agent; problem: null } | { problem: WorkflowAgentProblem }> {
  const page = agentPageId ? await one<Page>("SELECT * FROM pages WHERE id=?", agentPageId) : undefined;
  const agent = page && page.kind === "agent" && !page.deleted_at && page.workspace_id === workspaceId ? await loadAgent(page.id) : undefined;
  if (!page || !agent) return { problem: "unknown" };
  if (agent.status !== "active") return { problem: "inactive" };
  if (!agent.triggers.workflow) return { problem: "trigger" };
  if (runner && !(await mayUseAgent(runner, page, agent)).ok) return { problem: "access" };
  return { page, agent, problem: null };
}

// The agents a workflow editor may pick: active ones of the workspace with
// "As a workflow step" on that the editor may use.
export async function workflowAgentChoices(user: Identity, workspaceId: string) {
  const { moduleOff } = await import("../instance-modules");
  if (await moduleOff("agents")) return [];
  const out: { id: string; name: string; handle: string }[] = [];
  for (const p of await all<{ id: string }>("SELECT p.id FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.workspace_id=? AND a.status='active' AND p.deleted_at IS NULL ORDER BY p.title LIMIT 200", workspaceId)) {
    const found = await workflowAgent(user, p.id, workspaceId);
    if (!found.problem) out.push({ id: p.id, name: found.agent.name, handle: found.agent.handle });
  }
  return out;
}

// Whether the guard treats change tools as Ask first for this run: a
// workflow step's job in a test or dry run.
export async function forcedAskFirst(runId: string) {
  const job = await one<{ source: string }>("SELECT source FROM agent_jobs WHERE run_id=? AND trigger='workflow'", runId);
  if (!job) return false;
  try {
    return !!(JSON.parse(job.source || "{}") as Partial<WorkflowJobSource>).test;
  } catch {
    return true;
  }
}
export function isTestJob(source: string) {
  try {
    return !!(JSON.parse(source || "{}") as Partial<WorkflowJobSource>).test;
  } catch {
    return false;
  }
}

// The job ended (done, failed or cancelled): its waiting step is taken up now.
export async function wakeWorkflowStep(source: string) {
  let stepId = "";
  try {
    stepId = String((JSON.parse(source || "{}") as Partial<WorkflowJobSource>).workflowStepId || "");
  } catch {}
  if (!stepId) return;
  const woken = await run("UPDATE workflow_steps SET due_at=? WHERE id=? AND status='waiting'", Date.now(), stepId);
  if (woken.changes) {
    const { wakeAfterCommit } = await import("../workflows/queue");
    wakeAfterCommit();
  }
}

// What the step passes on: the answer, the suggestions with their state, the
// changes made (Allowed tools), from Flowplan's record of the run.
export async function workflowStepOutput(runId: string) {
  const answer = (await one<{ content: string }>("SELECT content FROM agent_messages WHERE run_id=? AND role='assistant' ORDER BY created_at DESC LIMIT 1", runId))?.content ?? "";
  const { runsOf } = await import("./views");
  const r = (await runsOf([runId]))[runId];
  return {
    answer: answer.slice(0, 50_000),
    suggestions: (r?.suggestions ?? []).map((s) => ({ id: s.id, tool: s.tool, summary: s.summary, state: s.state })),
    changes: (r?.steps ?? []).filter((s) => s.outcome === "applied").map((s) => ({ tool: s.tool, input: s.input })),
    runId,
  };
}
