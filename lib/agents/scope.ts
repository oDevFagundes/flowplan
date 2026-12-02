// An agent's context (openspec add-agents, agent-pages "Context scope"):
// the whole space it lives in, selected pages and databases with
// everything below them, or its space plus other spaces of the same
// workspace. Never outside its workspace. Pages added later to an included
// space or below an included page are part of it: checked on every call,
// nothing is listed ahead.
import { one } from "../db";
import type { Agent } from "./types";

type PageLite = { id: string; workspace_id: string; space_id: string | null; parent_id: string | null; deleted_at?: string | null };

export type ContextChecker = {
  // Whether a page (or a record's database, by its page id) lies inside.
  page: (pageId: string) => Promise<boolean>;
  // Keeps the items whose page lies inside.
  filter: <T>(items: T[], pageOf: (item: T) => string | null | undefined) => Promise<T[]>;
  // A short text of the context for the runtime's context description.
  describe: () => string;
};

export function contextChecker(agent: Pick<Agent, "workspaceId" | "spaceId" | "context">): ContextChecker {
  const cache = new Map<string, boolean>();
  const rows = new Map<string, PageLite | null>();
  const load = async (pageId: string) => {
    if (!rows.has(pageId)) rows.set(pageId, (await one<PageLite>("SELECT id,workspace_id,space_id,parent_id,deleted_at FROM pages WHERE id=?", pageId)) ?? null);
    return rows.get(pageId)!;
  };
  const spaces = new Set([agent.spaceId, ...(agent.context.mode === "spaces" ? agent.context.spaceIds : [])]);
  const roots = new Set(agent.context.mode === "pages" ? agent.context.pageIds : []);
  async function inside(pageId: string): Promise<boolean> {
    const page = await load(pageId);
    if (!page || page.workspace_id !== agent.workspaceId) return false;
    if (agent.context.mode !== "pages") return !!page.space_id && spaces.has(page.space_id);
    // A selected page or anything below it (sub-pages, pages below records).
    const seen = new Set<string>();
    let current: PageLite | null = page;
    while (current && !seen.has(current.id) && seen.size < 256) {
      if (roots.has(current.id)) return true;
      seen.add(current.id);
      current = current.parent_id ? await load(current.parent_id) : null;
    }
    return false;
  }
  const page = async (pageId: string) => {
    if (!cache.has(pageId)) cache.set(pageId, await inside(pageId));
    return cache.get(pageId)!;
  };
  return {
    page,
    async filter(items, pageOf) {
      const out = [];
      for (const item of items) {
        const pid = pageOf(item);
        if (pid && (await page(pid))) out.push(item);
      }
      return out;
    },
    describe() {
      if (agent.context.mode === "pages") return `Selected pages and everything below them (${agent.context.pageIds.length}).`;
      if (agent.context.mode === "spaces") return `Its space and ${agent.context.spaceIds.length} more space(s) of the workspace.`;
      return "The whole space it lives in.";
    },
  };
}
