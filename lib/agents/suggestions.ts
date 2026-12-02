// Suggested and allowed changes of agent runs (openspec add-agents design
// §6; agent-conversations "Suggested changes", "Allowed changes").
//
// Applying runs the tool again with its stored arguments as the deciding
// person, through the same code as any MCP call (command(): rights,
// versions, notifications, audit). The stored preview is never trusted:
// rights and the target are checked again, and a record changed since the
// suggestion is refused. Only the run's acting person decides – or, for runs
// without a person in the conversation, an editor of the agent.
import { z } from "zod";
import { one, run } from "../db";
import { auditAsync } from "../audit";
import { HttpError } from "../auth";
import { command } from "../api";
import { tools, type ToolPreview } from "../tools/catalog";
import type { Identity } from "../types";
import { requireAgent } from "./store";
import type { AgentUndo } from "./guard";

const UNATTENDED = new Set(["schedule", "workflow"]);
const suggestionInput = z.object({ suggestionId: z.uuid() });

type SuggestionRow = { id: string; run_id: string; tool: string; input: string; preview: string; state: string; page_id: string; acting_user_id: string | null; trigger: string };

async function decidable(user: Identity, suggestionId: string) {
  const s = await one<SuggestionRow>(
    "SELECT s.id,s.run_id,s.tool,s.input,s.preview,s.state,r.page_id,r.acting_user_id,r.trigger FROM agent_suggestions s JOIN agent_runs r ON r.id=s.run_id WHERE s.id=?",
    suggestionId,
  );
  if (!s) throw new HttpError(404, "Vorschlag nicht gefunden.");
  if (s.acting_user_id !== user.id) {
    if (!UNATTENDED.has(s.trigger)) throw new HttpError(403, "Diesen Vorschlag entscheidet die Person, für die der Agent gearbeitet hat.");
    await requireAgent(user, s.page_id, true);
  }
  if (s.state !== "open") throw new HttpError(409, "Dieser Vorschlag wurde schon entschieden.");
  return s;
}

async function decide(user: Identity, s: SuggestionRow, state: "applied" | "discarded" | "failed", result: unknown) {
  await run(
    "UPDATE agent_suggestions SET state=?,result=?,decided_by=?,decided_at=? WHERE id=? AND state='open'",
    state,
    result === undefined ? null : JSON.stringify(result),
    user.id,
    Date.now(),
    s.id,
  );
}

export async function applySuggestion(user: Identity, raw: unknown) {
  const { suggestionId } = suggestionInput.parse(raw);
  const s = await decidable(user, suggestionId);
  const tool = tools.find((t) => t.name === s.tool && t.write);
  if (!tool) throw new HttpError(400, "Dieses Werkzeug gibt es nicht mehr.");
  const preview = JSON.parse(s.preview) as ToolPreview;
  const args = tool.input.parse(JSON.parse(s.input)) as Record<string, unknown>;
  // The target as the suggestion saw it: a record changed meanwhile is refused.
  if (preview.target.rowId && preview.target.version !== undefined) {
    const row = await one<{ version: number }>("SELECT version FROM rows WHERE id=?", preview.target.rowId);
    if (!row || Number(row.version) !== Number(preview.target.version)) {
      const reason = "Der Eintrag wurde geändert, seit der Agent den Vorschlag gemacht hat.";
      await decide(user, s, "failed", { error: reason });
      throw new HttpError(409, reason);
    }
  }
  if (preview.target.revision && tool.name === "update_page" && args.markdown !== undefined && args.revision === undefined) args.revision = preview.target.revision;
  try {
    // As the person, but what the agent wrote mentions no agent into a run.
    const result = await tool.run({ ...user, viaAgent: true }, args as never);
    await decide(user, s, "applied", result);
    await auditAsync(user.id, "agent.suggestion.apply", s.page_id, `${s.tool} (run ${s.run_id})`);
    return { ok: true, state: "applied", result };
  } catch (e) {
    const reason = e instanceof HttpError ? e.message : "Der Vorschlag konnte nicht angewendet werden.";
    await decide(user, s, "failed", { error: reason });
    throw e instanceof HttpError ? e : new HttpError(500, reason);
  }
}

export async function discardSuggestion(user: Identity, raw: unknown) {
  const { suggestionId } = suggestionInput.parse(raw);
  const s = await decidable(user, suggestionId);
  await decide(user, s, "discarded", undefined);
  return { ok: true, state: "discarded" };
}

// Undo of an Allowed change (agent.undo): created items to the trash,
// changed ones back to their previous version.
export async function undoAgentStep(user: Identity, raw: unknown) {
  const { runId, n } = z.object({ runId: z.uuid(), n: z.number().int().min(1) }).parse(raw);
  const step = await one<{ undo: string | null; page_id: string; acting_user_id: string | null; trigger: string }>(
    "SELECT s.undo,r.page_id,r.acting_user_id,r.trigger FROM agent_steps s JOIN agent_runs r ON r.id=s.run_id WHERE s.run_id=? AND s.n=?",
    runId,
    n,
  );
  if (!step) throw new HttpError(404, "Schritt nicht gefunden.");
  if (step.acting_user_id !== user.id) {
    if (!UNATTENDED.has(step.trigger)) throw new HttpError(403, "Diesen Vorschlag entscheidet die Person, für die der Agent gearbeitet hat.");
    await requireAgent(user, step.page_id, true);
  }
  const undo = step.undo ? (JSON.parse(step.undo) as AgentUndo & { undone?: boolean }) : null;
  if (!undo) throw new HttpError(400, "Diese Änderung lässt sich nicht rückgängig machen.");
  if (undo.undone) throw new HttpError(409, "Diese Änderung wurde schon rückgängig gemacht.");
  switch (undo.action) {
    case "page.delete":
      await command(user, { action: "page.delete", pageId: undo.pageId });
      break;
    case "row.delete":
      await command(user, { action: "row.delete", pageId: undo.pageId, rowId: undo.rowId });
      break;
    case "snapshot.restore":
      await command(user, { action: "snapshot.restore", pageId: undo.pageId, snapshotId: undo.snapshotId });
      break;
    case "row.update": {
      const row = await one<{ version: number }>("SELECT version FROM rows WHERE id=? AND page_id=?", undo.rowId, undo.pageId);
      if (!row) throw new HttpError(404, "Eintrag nicht gefunden.");
      await command(user, { action: "row.update", pageId: undo.pageId, rowId: undo.rowId, version: row.version, cells: undo.cells });
      break;
    }
    case "comment.delete": {
      // Comments have no delete command: the comment the agent wrote for
      // this person, and only that one, goes again.
      const removed = await run("DELETE FROM comments WHERE id=? AND page_id=? AND author_id=?", undo.commentId, undo.pageId, user.id);
      if (!removed.changes) throw new HttpError(404, "Kommentar nicht gefunden.");
      break;
    }
  }
  await run("UPDATE agent_steps SET undo=? WHERE run_id=? AND n=?", JSON.stringify({ ...undo, undone: true }), runId, n);
  await auditAsync(user.id, "agent.undo", step.page_id, `${undo.action} (run ${runId}, step ${n})`);
  return { ok: true };
}
