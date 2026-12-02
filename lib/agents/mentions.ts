// Mentions of agents in comments (openspec add-agents design §9, spec
// agent-triggers "Mention in a comment" … "Editing a comment with a
// mention"). Two kinds of comments carry them:
//   - text comments (lib/inline-comments.ts): mention nodes with agentId,
//     offered in the mention list;
//   - page and record comments (comment.create in lib/api.ts): "@handle" in
//     the plain text.
// Saving such a comment checks each agent (at most 3) and queues one
// background run per agent (lib/agents/jobs.ts) as the person who
// mentioned it. When the run is done, its answer is posted once as a reply
// of that person marked as written by the agent – in the thread when
// everything the run read is visible to everyone who can read the thread,
// otherwise only into the person's conversation with a note in the thread.
// The answer is kept in agent_replies, never in the comment's body, so
// search, exports, webhooks and notifications never carry it; its sources
// are checked again for each viewer when a thread is read.
import { all, id, one, run, transaction } from "../db";
import { aiMayRead } from "../ai/access";
import { modulesOff } from "../instance-modules";
import { isGuest } from "../permissions";
import { asRecipient, mayHear } from "../comment-recipients";
import { usableSkills } from "../skills";
import { thirdPartyText } from "../tools/catalog";
import { limitAgentMessages, LimitError } from "../action-limits";
import { opsNotify } from "../workflows/notices";
import { pagesChanged } from "../workspace-live";
import { threadsChanged } from "../document-live";
import type { CommentNode } from "../comment-content";
import type { Identity, Page } from "../types";
import { contextChecker } from "./scope";
import { HANDLE_RESERVED_MS, loadAgent, mayUseAgent } from "./store";
import { enqueueAgentRun } from "./jobs";
import type { Agent } from "./types";

export const MENTION_AGENTS_MAX = 3;
// Why a mentioned agent did not start: the client words it.
export type MentionRefusal = "module" | "inactive" | "trigger" | "access" | "context" | "ai" | "limit" | "max" | "guest";
export type MentionOutcome = { pageId: string; name: string; handle: string; queued: boolean; reason?: MentionRefusal };
export type MentionSource = { kind: "comment" | "inline"; itemId: string; version: number; pageId: string; rowId: string | null; threadId?: string };

// ---- Agents in a comment ----

// The agents a mention node names (text comments), in order.
export function nodeAgentIds(content: CommentNode | null | undefined): string[] {
  const ids: string[] = [];
  const visit = (n: CommentNode) => {
    if (n.type === "mention" && n.attrs?.agentId && !ids.includes(n.attrs.agentId)) ids.push(n.attrs.agentId);
    n.content?.forEach(visit);
  };
  if (content) visit(content);
  return ids;
}

const HANDLE_AT = /(^|[^\p{L}\p{N}_.+-])@([a-z0-9][a-z0-9-]{1,63})(?![\p{L}\p{N}_-])/giu;
// The agents "@handle" names in plain text (page and record comments), in
// order: an agent's current handle, or an old one still reserved for it.
export async function textAgentIds(workspaceId: string, body: string): Promise<string[]> {
  if (!body.includes("@")) return [];
  const ids: string[] = [];
  for (const m of body.matchAll(HANDLE_AT)) {
    const handle = m[2].toLowerCase();
    const current = await one<{ page_id: string }>(
      "SELECT a.page_id FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.workspace_id=? AND a.handle=? AND p.deleted_at IS NULL",
      workspaceId,
      handle,
    );
    const pageId =
      current?.page_id ??
      (await one<{ page_id: string }>(
        "SELECT h.page_id FROM agent_handle_history h JOIN pages p ON p.id=h.page_id WHERE h.workspace_id=? AND h.handle=? AND h.released_at>? AND p.deleted_at IS NULL",
        workspaceId,
        handle,
        Date.now() - HANDLE_RESERVED_MS,
      ))?.page_id;
    if (pageId && !ids.includes(pageId)) ids.push(pageId);
  }
  return ids;
}

// Whether this person may mention this agent on this page (or record).
async function mentionable(user: Identity, page: Page, rowId: string | null, agentPage: Page, agent: Agent): Promise<MentionRefusal | null> {
  if (agentPage.deleted_at || agent.status !== "active") return "inactive";
  if (agentPage.workspace_id !== page.workspace_id) return "context";
  if (!agent.triggers.mention) return "trigger";
  if (!(await mayUseAgent(user, agentPage, agent)).ok) return "access";
  if (!(await contextChecker(agent).page(page.id))) return "context";
  if (!(await aiMayRead(user, page.id, rowId))) return "ai";
  return null;
}

// Checked again before a queued mention run starts (the worker).
export async function mentionStillAllowed(user: Identity, agentPage: Page, agent: Agent, raw: unknown) {
  const source = raw as Partial<MentionSource>;
  const page = source?.pageId ? await one<Page>("SELECT * FROM pages WHERE id=?", source.pageId) : undefined;
  if (!page || page.deleted_at) return false;
  return !(await mentionable(user, page, source.rowId ?? null, agentPage, agent));
}

// The mention list: active agents with the mentions trigger on that this
// person may use and whose context holds the page, matching the typed text;
// an old handle still reserved shows as "renamed to @new".
export async function agentMentionCandidates(user: Identity, page: Page, rowId: string | null, query: string) {
  if ((await modulesOff()).includes("agents") || (await isGuest(user, page.workspace_id))) return [];
  const q = query.trim().replace(/^@/, "").toLocaleLowerCase();
  const out: { id: string; name: string; handle: string; renamedFrom?: string }[] = [];
  const rows = await all<{ page_id: string; handle: string; old: string | null }>(
    `SELECT a.page_id,a.handle,NULL old FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.workspace_id=? AND a.status='active' AND p.deleted_at IS NULL
     UNION ALL SELECT a.page_id,a.handle,h.handle old FROM agent_handle_history h JOIN agents a ON a.page_id=h.page_id JOIN pages p ON p.id=h.page_id WHERE h.workspace_id=? AND h.released_at>? AND a.status='active' AND p.deleted_at IS NULL`,
    page.workspace_id,
    page.workspace_id,
    Date.now() - HANDLE_RESERVED_MS,
  );
  for (const r of rows) {
    const agentPage = await one<Page>("SELECT * FROM pages WHERE id=?", r.page_id);
    const agent = agentPage ? await loadAgent(r.page_id) : undefined;
    if (!agentPage || !agent) continue;
    const matches = r.old
      ? q.length > 0 && r.old.startsWith(q)
      : !q || agent.handle.includes(q) || agent.name.toLocaleLowerCase().includes(q);
    if (!matches || (await mentionable(user, page, rowId, agentPage, agent))) continue;
    out.push({ id: r.page_id, name: agent.name, handle: agent.handle, ...(r.old ? { renamedFrom: r.old } : {}) });
    if (out.length >= 20) break;
  }
  return out;
}

// Starts one reply per mentioned agent (at most 3). Each is checked on its
// own; a refused one does not stop the others, and the comment stays saved.
export async function mentionAgents(
  user: Identity,
  page: Page,
  source: MentionSource,
  agentIds: string[],
  comment: string,
  thread: string,
): Promise<MentionOutcome[]> {
  // A comment an agent writes (its add_comment tool, as the person) never
  // starts an agent (agent-triggers "Agents never start agents").
  if (!agentIds.length || user.agentRun || user.viaAgent) return [];
  const off = (await modulesOff()).includes("agents");
  const guest = await isGuest(user, page.workspace_id);
  const outcomes: MentionOutcome[] = [];
  for (const [i, agentId] of [...new Set(agentIds)].entries()) {
    const agentPage = await one<Page>("SELECT * FROM pages WHERE id=? AND kind='agent'", agentId);
    const agent = agentPage ? await loadAgent(agentId) : undefined;
    if (!agentPage || !agent || agentPage.workspace_id !== page.workspace_id) continue;
    const outcome: MentionOutcome = { pageId: agentId, name: agent.name, handle: agent.handle, queued: false };
    outcomes.push(outcome);
    let reason: MentionRefusal | null = off ? "module" : guest ? "guest" : i >= MENTION_AGENTS_MAX ? "max" : await mentionable(user, page, source.rowId, agentPage, agent);
    if (!reason)
      try {
        limitAgentMessages(user.id, agentId);
      } catch (e) {
        if (!(e instanceof LimitError)) throw e;
        reason = "limit";
      }
    if (reason) {
      outcome.reason = reason;
      continue;
    }
    await enqueueAgentRun({
      pageId: agentId,
      trigger: "mention",
      actingUserId: user.id,
      task: mentionTask(page, source, comment, thread),
      dedupeKey: `mention:${source.itemId}:v${source.version}:${agentId}`,
      source,
    });
    outcome.queued = true;
  }
  return outcomes;
}

// The person's comment is the task; the thread before it is data written
// by other people, framed like a tool result.
function mentionTask(page: Page, source: MentionSource, comment: string, thread: string) {
  const where = source.rowId ? `record ${source.rowId} of the database "${page.title}" (databaseId ${page.id})` : `the page "${page.title}" (pageId ${page.id})`;
  const parts = [comment.trim(), "", `[You were mentioned in a comment on ${where}. Your answer is posted as a reply in that comment thread; answer the comment directly.]`];
  if (thread.trim()) parts.push("", thirdPartyText(thread.trim().slice(0, 8000), "The comment thread so far"));
  return parts.join("\n");
}

// ---- The reply ----

export type ReplySources = { pages: string[]; rows: string[]; skills: string[]; untied: boolean };

// What a run read: pages and records its tools returned, the agent page
// itself (its instructions), the skills it loaded; untied: a tool returned
// something without a page or record ID.
export async function runSources(runId: string, agentPageId: string): Promise<ReplySources> {
  const pages = new Set<string>([agentPageId]),
    rows = new Set<string>(),
    skills = new Set<string>();
  let untied = false;
  for (const s of await all<{ tool: string; input: string; returned: string }>("SELECT tool,input,returned FROM agent_steps WHERE run_id=? AND outcome IN ('ok','applied')", runId)) {
    if (s.tool === "load_skill") {
      try {
        skills.add(String((JSON.parse(s.input) as { name?: string }).name ?? ""));
      } catch {
        untied = true;
      }
      continue;
    }
    let r: { pages?: string[]; rows?: string[] } = {};
    try {
      r = JSON.parse(s.returned) ?? {};
    } catch {}
    for (const p of r.pages ?? []) pages.add(p.toLowerCase());
    for (const w of r.rows ?? []) rows.add(w.toLowerCase());
    if (!r.pages?.length && !r.rows?.length && s.tool !== "list_workspaces") untied = true;
  }
  return { pages: [...pages], rows: [...rows], skills: [...skills], untied };
}

// Whether one person may read everything in `sources`.
export function sourceChecker() {
  const pageCache = new Map<string, Page | null>();
  const rowPage = new Map<string, string | null>();
  const skills = new Map<string, Set<string>>();
  const loadPage = async (pid: string) => {
    if (!pageCache.has(pid)) pageCache.set(pid, (await one<Page>("SELECT * FROM pages WHERE id=?", pid)) ?? null);
    return pageCache.get(pid)!;
  };
  return async function visibleTo(userId: string, sources: ReplySources): Promise<boolean> {
    if (sources.untied) return false;
    for (const pid of sources.pages) {
      const p = await loadPage(pid);
      if (!p || p.deleted_at || !(await mayHear(userId, p, null))) return false;
    }
    for (const rid of sources.rows) {
      if (!rowPage.has(rid)) rowPage.set(rid, (await one<{ page_id: string }>("SELECT page_id FROM rows WHERE id=?", rid))?.page_id ?? null);
      const pid = rowPage.get(rid);
      const p = pid ? await loadPage(pid) : null;
      if (!p || p.deleted_at || !(await mayHear(userId, p, rid))) return false;
    }
    if (sources.skills.length) {
      if (!skills.has(userId)) {
        const who = await asRecipient(userId);
        skills.set(userId, new Set(who ? (await usableSkills(who)).map((s) => s.name) : []));
      }
      if (sources.skills.some((s) => !skills.get(userId)!.has(s))) return false;
    }
    return true;
  };
}

export function mergeSources(...all: ReplySources[]): ReplySources {
  return {
    pages: [...new Set(all.flatMap((s) => s.pages ?? []))],
    rows: [...new Set(all.flatMap((s) => s.rows ?? []))],
    skills: [...new Set(all.flatMap((s) => s.skills ?? []))],
    untied: all.some((s) => s.untied),
  };
}
// The sources of the agent replies a mention's task may have quoted: the
// earlier replies of the same thread (text comments) or page or record
// (page and record comments) that went into the thread.
async function quotedSources(kind: "comment" | "inline", pageId: string, rowId: string | null, threadId: string): Promise<ReplySources[]> {
  const rows =
    kind === "inline"
      ? await all<{ sources: string }>("SELECT r.sources FROM agent_replies r JOIN inline_messages m ON m.id=r.item_id WHERE r.kind='inline' AND m.thread_id=? AND r.private=0", threadId)
      : await all<{ sources: string }>("SELECT sources FROM agent_replies WHERE kind='comment' AND page_id=? AND row_id IS NOT DISTINCT FROM ? AND private=0", pageId, rowId);
  return rows.map((r) => {
    try {
      return { pages: [], rows: [], skills: [], untied: false, ...JSON.parse(r.sources) } as ReplySources;
    } catch {
      return { pages: [], rows: [], skills: [], untied: true };
    }
  });
}

const READERS_MAX = 5000;
// Everyone who can read the thread's page (and record): members and guests.
async function threadReaders(page: Page, rowId: string | null) {
  const people = await all<{ user_id: string }>(
    "SELECT user_id FROM members WHERE workspace_id=? UNION SELECT user_id FROM workspace_guests WHERE workspace_id=?",
    page.workspace_id,
    page.workspace_id,
  );
  if (people.length > READERS_MAX) return null;
  const readers: string[] = [];
  for (const p of people) if (await mayHear(p.user_id, page, rowId)) readers.push(p.user_id);
  return readers;
}

// Posts the reply of a mention run once (agent_replies.run_id). Called by
// the job at its end; a second call changes nothing.
export async function postMentionReply(runId: string, raw: unknown) {
  const source = raw as Partial<MentionSource>;
  if (!source?.kind || !source.itemId || !source.pageId) return null;
  const kind = source.kind;
  if (await one("SELECT 1 FROM agent_replies WHERE run_id=?", runId)) return null;
  const runRow = await one<{ page_id: string; acting_user_id: string | null; status: string }>("SELECT page_id,acting_user_id,status FROM agent_runs WHERE id=?", runId);
  if (!runRow?.acting_user_id || runRow.status !== "done") return null;
  const answer = (await one<{ content: string }>("SELECT content FROM agent_messages WHERE run_id=? AND role='assistant' ORDER BY created_at DESC LIMIT 1", runId))?.content ?? "";
  if (!answer.trim()) return null;
  const page = await one<Page>("SELECT * FROM pages WHERE id=?", source.pageId);
  if (!page || page.deleted_at) return null;
  const rowId = source.rowId ?? null;
  // The comment or thread may be gone meanwhile: then nothing is posted.
  const thread =
    source.kind === "inline"
      ? await one<{ id: string }>("SELECT t.id FROM inline_threads t JOIN inline_messages m ON m.thread_id=t.id WHERE m.id=? AND t.page_id=?", source.itemId, page.id)
      : await one<{ id: string }>("SELECT id FROM comments WHERE id=? AND page_id=?", source.itemId, page.id);
  if (!thread) return null;
  // The task quoted earlier agent replies of the thread (mentionThread,
  // plainCommentThread): what they read counts as read by this run as well.
  const sources = mergeSources(await runSources(runId, runRow.page_id), ...(await quotedSources(source.kind, page.id, rowId, thread.id)));
  const readers = await threadReaders(page, rowId);
  const visibleTo = sourceChecker();
  let open = !!readers;
  for (const uid of readers ?? []) if (!(await visibleTo(uid, sources))) open = false;
  if (open && !(await visibleTo(runRow.acting_user_id, sources))) open = false;
  const replyId = id(),
    itemId = id(),
    now = Date.now();
  const author = await one<{ name: string }>("SELECT name FROM users WHERE id=?", runRow.acting_user_id);
  // The reply and its comment together, or neither (a retry posts it then).
  const posted = await transaction(async () => {
    const kept = await run(
      "INSERT INTO agent_replies(id,run_id,agent_page_id,acting_user_id,page_id,row_id,kind,item_id,answer,private,sources,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id) DO NOTHING",
      replyId,
      runId,
      runRow.page_id,
      runRow.acting_user_id,
      page.id,
      rowId,
      kind,
      itemId,
      answer,
      open ? 0 : 1,
      JSON.stringify(sources),
      now,
    );
    if (!kept.changes) return false;
    if (kind === "inline") {
      await run(
        "INSERT INTO inline_messages(id,thread_id,author_id,author_name,body,agent_page_id) VALUES(?,?,?,?,'',?)",
        itemId,
        thread.id,
        runRow.acting_user_id,
        author?.name ?? "",
        runRow.page_id,
      );
      await run("UPDATE inline_threads SET version=version+1 WHERE id=?", thread.id);
    } else await run("INSERT INTO comments(id,page_id,row_id,author_id,body,agent_page_id) VALUES(?,?,?,?,'',?)", itemId, page.id, rowId, runRow.acting_user_id, runRow.page_id);
    return true;
  });
  if (!posted) return null;
  if (source.kind === "inline") threadsChanged(page.id, rowId);
  else pagesChanged([page.id]);
  if (!open) {
    const agentName = (await loadAgent(runRow.page_id))?.name ?? "";
    await opsNotify([runRow.acting_user_id], runRow.page_id, (tr) =>
      tr(
        `Agent „${agentName}“ hat dir privat geantwortet: Die Antwort enthält Inhalte, die nicht alle Leser des Kommentars sehen dürfen. Sie steht in deiner Unterhaltung mit dem Agenten.`,
        `Agent “${agentName}” answered you privately: the answer contains things not everyone who reads the comment may see. It is in your conversation with the agent.`,
      ),
    );
  }
  return { itemId, private: !open };
}

// ---- Reading replies ----

export type AgentReplyView = {
  agent: { pageId: string; name: string; handle: string; deleted: boolean };
  personName: string;
  // null: only the note (private, or not everything is visible to this viewer).
  answer: string | null;
  private: boolean;
  mine: boolean;
  runId: string;
  conversationId: string | null;
  // Only for the person who mentioned the agent: the run's suggestions and
  // changes (agent-triggers: shown only to that person to apply).
  run?: import("./views").ChatRun;
};

// The replies among these comments or messages, as this viewer may see them.
export async function agentReplyViews(viewer: Identity, kind: "comment" | "inline", itemIds: string[]): Promise<Map<string, AgentReplyView>> {
  const out = new Map<string, AgentReplyView>();
  if (!itemIds.length) return out;
  const marks = itemIds.map(() => "?").join(",");
  const rows = await all<{ item_id: string; run_id: string; agent_page_id: string; acting_user_id: string | null; answer: string; private: number; sources: string; title: string; handle: string | null; deleted_at: string | null; person: string | null; conversation_id: string | null }>(
    `SELECT r.item_id,r.run_id,r.agent_page_id,r.acting_user_id,r.answer,r.private,r.sources,p.title,a.handle,p.deleted_at,u.name person,ar.conversation_id
     FROM agent_replies r JOIN pages p ON p.id=r.agent_page_id LEFT JOIN agents a ON a.page_id=r.agent_page_id LEFT JOIN users u ON u.id=r.acting_user_id LEFT JOIN agent_runs ar ON ar.id=r.run_id
     WHERE r.kind=? AND r.item_id IN (${marks})`,
    kind,
    ...itemIds,
  );
  const visibleTo = sourceChecker();
  const mineRuns = rows.filter((r) => r.acting_user_id === viewer.id).map((r) => r.run_id);
  const runs = mineRuns.length ? await (await import("./views")).runsOf(mineRuns) : {};
  for (const r of rows) {
    let sources: ReplySources = { pages: [], rows: [], skills: [], untied: true };
    try {
      sources = { pages: [], rows: [], skills: [], untied: false, ...JSON.parse(r.sources) };
    } catch {}
    const mine = r.acting_user_id === viewer.id;
    const shown = !Number(r.private) && (await visibleTo(viewer.id, sources));
    out.set(r.item_id, {
      agent: { pageId: r.agent_page_id, name: r.title, handle: r.handle ?? "", deleted: !!r.deleted_at },
      personName: r.person ?? "",
      answer: shown ? r.answer : null,
      private: !!Number(r.private),
      mine,
      runId: r.run_id,
      conversationId: mine ? r.conversation_id : null,
      ...(mine && runs[r.run_id] ? { run: runs[r.run_id] } : {}),
    });
  }
  return out;
}

// Agent mention nodes with the agent's current handle when read; a deleted
// agent shows as "@handle (deleted)" without a link.
export async function currentAgentMentions(content: CommentNode, workspaceId: string, cache = new Map<string, { handle: string; deleted: boolean } | null>()): Promise<CommentNode> {
  const visit = async (n: CommentNode): Promise<CommentNode> => {
    if (n.type === "mention" && n.attrs?.agentId) {
      const agentId = n.attrs.agentId;
      if (!cache.has(agentId)) {
        const a = await one<{ handle: string; deleted_at: string | null }>("SELECT a.handle,p.deleted_at FROM agents a JOIN pages p ON p.id=a.page_id WHERE a.page_id=? AND a.workspace_id=?", agentId, workspaceId);
        cache.set(agentId, a ? { handle: a.handle, deleted: !!a.deleted_at } : null);
      }
      const a = cache.get(agentId);
      if (!a) return { ...n, attrs: { userId: null, agentId: null, label: `${n.attrs.label} (deleted)` } };
      return { ...n, attrs: a.deleted ? { userId: null, agentId: null, label: `${a.handle} (deleted)` } : { userId: null, agentId, label: a.handle } };
    }
    return n.content ? { ...n, content: await Promise.all(n.content.map(visit)) } : n;
  };
  return await visit(content);
}

// The thread of a page or record comment as starting context: the earlier
// comments on the same page or record (the last 20), agent replies only as
// far as this person may see them; guests' comments included.
export async function plainCommentThread(user: Identity, pageId: string, rowId: string | null, except: string) {
  const comments = (
    await all<{ id: string; name: string; body: string; agent_page_id: string | null; created_at: string }>(
      `SELECT c.id,COALESCE(u.name,'') name,c.body,c.agent_page_id,c.created_at FROM comments c LEFT JOIN users u ON u.id=c.author_id WHERE c.page_id=? AND c.row_id IS NOT DISTINCT FROM ? AND c.id<>?
       UNION ALL SELECT id,name || ' (guest)' name,body,NULL agent_page_id,created_at FROM shared_comments WHERE page_id=? AND row_id IS NOT DISTINCT FROM ?
       ORDER BY created_at DESC LIMIT 20`,
      pageId,
      rowId,
      except,
      pageId,
      rowId,
    )
  ).reverse();
  const views = await agentReplyViews(user, "comment", comments.filter((c) => c.agent_page_id).map((c) => c.id));
  const lines: string[] = [];
  for (const c of comments) {
    if (c.agent_page_id) {
      const view = views.get(c.id);
      if (view?.answer) lines.push(`${view.agent.name} (agent): ${view.answer}`);
    } else lines.push(`${c.name}: ${c.body}`);
  }
  return lines.join("\n\n");
}
