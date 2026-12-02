// The guard for agent runs in Flowplan's MCP handler (openspec add-agents
// design §4). personal-agents only gets what Flowplan offers: for a request
// with a run token,
//   1. tools/list returns the tools of the agent's groups that are not Off,
//      allowed by the instance's modules, the token scope and the acting
//      person's role;
//   2. tools/call checks again – the tool is in that list, the arguments
//      pass its schema, every page or record lies inside the agent's
//      context and may be read by the AI;
//   3. read and Allowed tools run as the acting person; Ask-first tools
//      store a suggestion (their preview) and change nothing;
//   4. results pass the AI filter and the context, are framed as data and
//      capped at 20,000 characters;
//   5. every served call is recorded in agent_steps – the source of the
//      Activity tab, citations and audit, not the runtime's events.
// The agent's setup is read at the version the run started with.
import { z } from "zod";
import { all, id, one, run } from "../db";
import { HttpError } from "../auth";
import { aiMayRead } from "../ai/access";
import { localizedMessage } from "../i18n-errors";
import { contentLocale } from "../content-locale";
import { captureHandledError } from "../error-details";
import { memberRole } from "../permissions";
import { modulesOff, toolModule } from "../instance-modules";
import { Parts, thirdPartyAnswer, tools, type Tool, type ToolPreview } from "../tools/catalog";
import type { Identity } from "../types";
import { contextChecker, type ContextChecker } from "./scope";
import { CHANGE_GROUPS, READ_GROUPS, RUN_GROUPS, type Agent, type AgentContext, type ToolMode, type ToolModes } from "./types";

export const AGENT_RESULT_MAX = 20_000;
// What agent_steps keeps of a result (the Activity tab shows it).
const STEP_RESULT_MAX = 4_000;
const STEP_INPUT_MAX = 8_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AgentToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent?: { flowplanSuggestion: { id: string; summary: string } };
};
type RunRef = NonNullable<Identity["agentRun"]>;
type RunContext = {
  ref: RunRef;
  agent: Pick<Agent, "pageId" | "workspaceId" | "spaceId" | "context" | "tools">;
  checker: ContextChecker;
  editor: boolean;
  // A workflow's test or dry run (task 11.1): change tools are Ask first,
  // even those set to Allowed, so the run changes nothing.
  askFirst: boolean;
};
type Offered = { tool: Tool; mode: "read" | ToolMode };

const message = (e: unknown) =>
  e instanceof z.ZodError
    ? `Invalid arguments: ${e.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`
    : e instanceof HttpError
      ? localizedMessage(e.message, contentLocale())
      : "The request could not be processed.";
const errorResult = (text: string): AgentToolResult => ({ isError: true, content: [{ type: "text", text }] });

// The run, the agent at the run's version, and who acts.
async function runContext(user: Identity): Promise<RunContext> {
  const ref = user.agentRun!;
  const runRow = await one<{ status: string }>("SELECT status FROM agent_runs WHERE id=?", ref.runId);
  if (!runRow || runRow.status !== "running") throw new HttpError(401, "Dieser Lauf ist beendet.");
  const page = await one<{ workspace_id: string; space_id: string; deleted_at: string | null; kind: string }>(
    "SELECT workspace_id,space_id,deleted_at,kind FROM pages WHERE id=?",
    ref.pageId,
  );
  if (!page || page.deleted_at || page.kind !== "agent") throw new HttpError(403, "Agent nicht gefunden.");
  if ((await modulesOff()).includes("agents")) throw new HttpError(403, "Agenten sind auf dieser Instanz ausgeschaltet.");
  const version = await one<{ snapshot: string }>("SELECT snapshot FROM agent_versions WHERE page_id=? AND version=?", ref.pageId, ref.agentVersion);
  if (!version) throw new HttpError(403, "Agent nicht gefunden.");
  const snap = JSON.parse(version.snapshot) as { context: AgentContext; tools: ToolModes };
  const agent = { pageId: ref.pageId, workspaceId: page.workspace_id, spaceId: page.space_id, context: snap.context, tools: snap.tools };
  const role = await memberRole(user, page.workspace_id);
  const { forcedAskFirst } = await import("./workflow-step");
  const askFirst = ref.trigger === "workflow" && (await forcedAskFirst(ref.runId));
  return { ref, agent, checker: contextChecker(agent), editor: role === "owner" || role === "editor", askFirst };
}

// Step 1: the tools this run may use, with their mode.
function offered(ctx: RunContext, off: readonly string[]): Offered[] {
  const out: Offered[] = [];
  for (const tool of tools) {
    if (!tool.group || tool.ai) continue;
    const module = toolModule(tool.name);
    if (module && off.includes(module)) continue;
    let mode = ctx.agent.tools[tool.group] ?? "off";
    if (mode === "off") continue;
    const changes = CHANGE_GROUPS.includes(tool.group) || RUN_GROUPS.includes(tool.group);
    if (changes && ctx.askFirst && mode === "allowed") mode = "ask";
    if (changes) {
      // A read token (an MCP client asking the agent) makes change groups Off;
      // so does a person who may not change anything in the workspace.
      if (ctx.ref.scope !== "write" || !ctx.editor) continue;
      if (!tool.write) {
        out.push({ tool, mode: "read" });
        continue;
      }
      // A change tool without a preview cannot ask first.
      if (mode === "ask" && !tool.preview) continue;
      out.push({ tool, mode });
    } else if (READ_GROUPS.includes(tool.group)) {
      if (tool.write) continue;
      out.push({ tool, mode: "read" });
    }
  }
  return out;
}

export async function agentToolList(user: Identity) {
  const ctx = await runContext(user);
  return offered(ctx, await modulesOff()).map((o) => o.tool);
}

// ---- Step 2: inputs inside the context ----

async function checkInputs(user: Identity, ctx: RunContext, tool: Tool, args: Record<string, unknown>) {
  const outside = () => new HttpError(403, "This page or record is outside this agent's context.");
  if (typeof args.workspaceId === "string" && args.workspaceId !== ctx.agent.workspaceId) throw outside();
  const pages = (["pageId", "databaseId", "parentId"] as const).map((k) => args[k]).filter((v): v is string => typeof v === "string");
  for (const pageId of pages) {
    if (!(await ctx.checker.page(pageId))) throw outside();
    const rowId = typeof args.recordId === "string" && pageId === (args.databaseId ?? args.pageId) ? args.recordId : null;
    if (!(await aiMayRead(user, pageId, rowId))) throw new HttpError(403, "Diese Seite ist für die KI gesperrt.");
  }
  if (typeof args.spaceId === "string") {
    const context = ctx.agent.context;
    const spaces = new Set([ctx.agent.spaceId, ...(context.mode === "spaces" ? context.spaceIds : [])]);
    // With selected pages, new pages go below one of them.
    // Searching or listing within a space with selected pages: the
    // results are filtered below.
    if (context.mode === "pages" ? tool.name === "create_page" && typeof args.parentId !== "string" : !spaces.has(args.spaceId)) throw outside();
  }
}

// ---- Step 4: results inside the context, readable by the AI ----

type Returned = { pages: Set<string>; rows: Set<string> };
async function keepItem(user: Identity, ctx: RunContext, item: Record<string, unknown>, returned: Returned): Promise<boolean> {
  const ref = [item.pageId, item.databaseId, item.id].find((v): v is string => typeof v === "string" && UUID.test(v));
  if (!ref) return true;
  const isPage = !!(await one("SELECT 1 FROM pages WHERE id=?", ref));
  if (!isPage) return true;
  if (!(await ctx.checker.page(ref))) return false;
  const rowId = [item.recordId, item.rowId].find((v): v is string => typeof v === "string" && UUID.test(v)) ?? null;
  if (!(await aiMayRead(user, ref, rowId))) return false;
  returned.pages.add(ref);
  if (rowId) returned.rows.add(rowId);
  return true;
}
async function filterValue(user: Identity, ctx: RunContext, value: unknown, returned: Returned, depth = 0): Promise<unknown> {
  if (depth > 6 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      if (item && typeof item === "object" && !Array.isArray(item) && !(await keepItem(user, ctx, item as Record<string, unknown>, returned))) continue;
      out.push(await filterValue(user, ctx, item, returned, depth + 1));
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = await filterValue(user, ctx, v, returned, depth + 1);
  return out;
}
// list_workspaces: only the agent's workspace and the spaces of its context.
function onlyAgentWorkspace(ctx: RunContext, value: unknown) {
  const v = value as { workspaces?: { id: string; spaces?: { id: string }[] }[] };
  if (!Array.isArray(v?.workspaces)) return value;
  const context = ctx.agent.context;
  const spaces = new Set([ctx.agent.spaceId, ...(context.mode === "spaces" ? context.spaceIds : [])]);
  return {
    ...v,
    workspaces: v.workspaces
      .filter((w) => w.id === ctx.agent.workspaceId)
      .map((w) => ({ ...w, ...(Array.isArray(w.spaces) ? { spaces: w.spaces.filter((s) => spaces.has(s.id)) } : {}) })),
  };
}

const cap = (text: string, max = AGENT_RESULT_MAX) => (text.length > max ? `${text.slice(0, max)}\n\n[… cut after ${max} characters]` : text);

// ---- Step 5: Flowplan's own record ----

async function recordStep(
  ctx: RunContext,
  step: { tool: string; input: unknown; result: string; mode: "read" | "ask" | "allowed"; outcome: "ok" | "refused" | "suggested" | "applied" | "error"; returned?: Returned; undo?: unknown; ms: number },
) {
  const input = JSON.stringify(step.input ?? {});
  const returned = step.returned ? { pages: [...step.returned.pages], rows: [...step.returned.rows] } : { pages: [], rows: [] };
  // n: the next number of this run, taken in the statement itself.
  await run(
    "INSERT INTO agent_steps(run_id,n,tool,input,result,mode,outcome,returned,undo,ms,created_at) SELECT ?,COALESCE(MAX(n),0)+1,?,?,?,?,?,?,?,?,? FROM agent_steps WHERE run_id=?",
    ctx.ref.runId,
    step.tool,
    input.length > STEP_INPUT_MAX ? input.slice(0, STEP_INPUT_MAX) : input,
    step.result.slice(0, STEP_RESULT_MAX),
    step.mode,
    step.outcome,
    JSON.stringify(returned),
    step.undo === undefined ? null : JSON.stringify(step.undo),
    Math.round(step.ms),
    Date.now(),
    ctx.ref.runId,
  );
  return (await one<{ n: number }>("SELECT MAX(n) n FROM agent_steps WHERE run_id=?", ctx.ref.runId))!.n;
}

// How an Allowed change is taken back (agent-conversations "Allowed changes"):
// created items go to the trash, changed ones get their previous version.
// `before` is what was captured before the call (beforeChange).
export type AgentUndo =
  | { action: "page.delete"; pageId: string }
  | { action: "row.delete"; pageId: string; rowId: string }
  | { action: "comment.delete"; pageId: string; commentId: string }
  | { action: "snapshot.restore"; pageId: string; snapshotId: string }
  | { action: "row.update"; pageId: string; rowId: string; cells: Record<string, unknown> };
type Before = { snapshotId?: string; cells?: Record<string, unknown> };
async function beforeChange(user: Identity, tool: string, args: Record<string, unknown>): Promise<Before> {
  if ((tool === "update_page" && args.markdown !== undefined) || tool === "append_to_page") {
    const { command } = await import("../api");
    const { id: snapshotId } = (await command(user, { action: "page.snapshot", pageId: args.pageId })) as { id: string };
    return { snapshotId };
  }
  if (tool === "update_record" && args.properties !== undefined) {
    const row = await one<{ cells: string }>("SELECT cells FROM rows WHERE id=? AND page_id=?", args.recordId as string, args.databaseId as string);
    return { cells: row ? (JSON.parse(row.cells) as Record<string, unknown>) : {} };
  }
  return {};
}
async function undoOf(tool: string, args: Record<string, unknown>, value: unknown, before: Before): Promise<AgentUndo | null> {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  if (tool === "create_page" && typeof v.id === "string") return { action: "page.delete", pageId: v.id };
  if (tool === "create_record" && typeof v.id === "string") return { action: "row.delete", pageId: String(v.databaseId ?? args.databaseId), rowId: v.id };
  if (tool === "add_comment" && typeof v.commentId === "string") return { action: "comment.delete", pageId: String(args.pageId), commentId: v.commentId };
  if (before.snapshotId) return { action: "snapshot.restore", pageId: String(args.pageId), snapshotId: before.snapshotId };
  if (before.cells && tool === "update_record") {
    const after = await one<{ cells: string }>("SELECT cells FROM rows WHERE id=?", args.recordId as string);
    const now = after ? (JSON.parse(after.cells) as Record<string, unknown>) : {};
    const changed = Object.fromEntries(
      Object.keys({ ...before.cells, ...now })
        .filter((k) => JSON.stringify(before.cells![k]) !== JSON.stringify(now[k]))
        .map((k) => [k, before.cells![k] ?? null]),
    );
    return Object.keys(changed).length ? { action: "row.update", pageId: String(args.databaseId), rowId: String(args.recordId), cells: changed } : null;
  }
  return null;
}

// Step 2–5 for one call.
export async function agentCallTool(user: Identity, name: unknown, rawArgs: unknown): Promise<AgentToolResult> {
  const started = performance.now();
  const ctx = await runContext(user);
  const list = offered(ctx, await modulesOff());
  const found = list.find((o) => o.tool.name === name);
  const toolName = typeof name === "string" ? name.slice(0, 100) : String(name);
  if (!found) {
    const text = `The tool ${toolName} is not available to this agent.`;
    await recordStep(ctx, { tool: toolName, input: rawArgs, result: text, mode: "read", outcome: "refused", ms: performance.now() - started });
    return errorResult(text);
  }
  const { tool, mode } = found;
  const stepMode = mode === "read" ? "read" : mode === "ask" ? "ask" : "allowed";
  let args: Record<string, unknown>;
  try {
    args = tool.input.parse(rawArgs ?? {}) as Record<string, unknown>;
    await checkInputs(user, ctx, tool, args);
  } catch (e) {
    const text = message(e);
    await recordStep(ctx, { tool: tool.name, input: rawArgs, result: text, mode: stepMode, outcome: "refused", ms: performance.now() - started });
    return errorResult(text);
  }
  // Ask first: a suggestion, nothing changes.
  if (mode === "ask") {
    let preview: ToolPreview;
    try {
      preview = await tool.preview!(user, args as never);
    } catch (e) {
      const text = message(e);
      await recordStep(ctx, { tool: tool.name, input: args, result: text, mode: "ask", outcome: "refused", ms: performance.now() - started });
      return errorResult(text);
    }
    const suggestionId = id();
    const text = `This change was not made: it waits for the person to apply it. Suggested: ${preview.summary}.`;
    const n = await recordStep(ctx, { tool: tool.name, input: args, result: text, mode: "ask", outcome: "suggested", ms: performance.now() - started });
    await run(
      "INSERT INTO agent_suggestions(id,run_id,step_n,tool,input,preview,state,created_at) VALUES(?,?,?,?,?,?,'open',?)",
      suggestionId,
      ctx.ref.runId,
      n,
      tool.name,
      JSON.stringify(args),
      JSON.stringify(preview),
      Date.now(),
    );
    return { content: [{ type: "text", text }], structuredContent: { flowplanSuggestion: { id: suggestionId, summary: preview.summary } } };
  }
  // Read and Allowed: run as the acting person.
  const returned: Returned = { pages: new Set(), rows: new Set() };
  try {
    const before = mode === "allowed" ? await beforeChange(user, tool.name, args) : {};
    let value = await tool.run(user, args as never);
    if (tool.name === "list_workspaces") value = onlyAgentWorkspace(ctx, value);
    else if (!(value instanceof Parts)) value = await filterValue(user, ctx, value, returned);
    // Inputs that passed the checks are returned items as well.
    for (const k of ["pageId", "databaseId"] as const) if (typeof args[k] === "string") returned.pages.add(args[k] as string);
    if (typeof args.recordId === "string") returned.rows.add(args.recordId);
    const framed = thirdPartyAnswer(value);
    const texts = framed instanceof Parts ? framed.texts : [typeof framed === "string" ? framed : JSON.stringify(framed, null, 2)];
    // One cap over all parts.
    let left = AGENT_RESULT_MAX;
    const content = texts.map((t) => {
      const text = cap(t, Math.max(0, left));
      left -= text.length;
      return { type: "text" as const, text };
    });
    const undo = mode === "allowed" ? await undoOf(tool.name, args, value, before) : undefined;
    await recordStep(ctx, {
      tool: tool.name,
      input: args,
      result: content.map((c) => c.text).join("\n"),
      mode: stepMode,
      outcome: mode === "allowed" ? "applied" : "ok",
      returned,
      undo: undo ?? undefined,
      ms: performance.now() - started,
    });
    return { content };
  } catch (e) {
    if (!(e instanceof HttpError) && !(e instanceof z.ZodError)) {
      console.error("Agent tool failed", e);
      captureHandledError(e, `agent.${tool.name}`);
    }
    const text = message(e);
    await recordStep(ctx, { tool: tool.name, input: args, result: text, mode: stepMode, outcome: "error", ms: performance.now() - started });
    return errorResult(text);
  }
}

// The steps Flowplan served for a run (Activity tab, citations).
export async function runSteps(runId: string) {
  return await all<{ n: number; tool: string; input: string; result: string; mode: string; outcome: string; returned: string; undo: string | null; ms: number }>(
    "SELECT n,tool,input,result,mode,outcome,returned,undo,ms FROM agent_steps WHERE run_id=? ORDER BY n",
    runId,
  );
}
