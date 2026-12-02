// An agent page in a workspace archive (lib/archive.ts): its setup, never
// its conversations, runs or run tokens. Imported as a draft owned by the
// importer, with a handle made from its title, links into the archive mapped and access
// lists (people of the old workspace) left out.
import { z } from "zod";
import { one, run } from "../db";
import { createAgentRecord, loadAgent } from "./store";
import { TOOL_GROUPS } from "./types";

const mode = z.enum(["off", "ask", "allowed"]);
export const agentArchiveSchema = z.object({
  handle: z.string().max(40),
  description: z.string().max(500),
  instructions: z.string().max(20_000),
  context: z.object({ mode: z.enum(["space", "pages", "spaces"]), pageIds: z.array(z.uuid()).max(200), spaceIds: z.array(z.uuid()).max(200) }),
  model: z.string().max(200).nullable(),
  stepLimit: z.union([z.literal(5), z.literal(10), z.literal(25)]),
  tools: z.partialRecord(z.enum(TOOL_GROUPS), mode),
  accessMode: z.enum(["readers", "editors", "selected"]),
});
export type AgentArchive = z.infer<typeof agentArchiveSchema>;

export async function agentArchive(pageId: string): Promise<AgentArchive | undefined> {
  const a = await loadAgent(pageId);
  if (!a) return undefined;
  return {
    handle: a.handle,
    description: a.description,
    instructions: a.instructions,
    context: a.context,
    model: a.model,
    stepLimit: a.stepLimit as 5 | 10 | 25,
    tools: a.tools,
    accessMode: a.access.mode,
  };
}

export async function importAgent(pageId: string, workspaceId: string, data: AgentArchive, userId: string, pageMap: Map<string, string>, spaceMap: Map<string, string>) {
  // The handle is made from the page's title (design §15), numbered with
  // it when taken; the archive's handle is only kept for older readers.
  const page = await one<{ title: string }>("SELECT title FROM pages WHERE id=?", pageId);
  await createAgentRecord(pageId, workspaceId, userId, page?.title || data.handle);
  const pageIds = data.context.pageIds.map((p) => pageMap.get(p)).filter((p): p is string => !!p);
  const spaceIds = data.context.spaceIds.map((s) => spaceMap.get(s)).filter((s): s is string => !!s);
  const context = data.context.mode === "pages" && !pageIds.length ? { mode: "space", pageIds: [], spaceIds: [] } : { mode: data.context.mode, pageIds, spaceIds };
  await run(
    "UPDATE agents SET description=?,instructions=?,context=?,model=?,step_limit=?,tools=?,access=? WHERE page_id=?",
    data.description,
    data.instructions,
    JSON.stringify(context),
    data.model,
    data.stepLimit,
    JSON.stringify({ ...(await loadAgent(pageId))!.tools, ...data.tools }),
    JSON.stringify({ mode: data.accessMode === "selected" ? "editors" : data.accessMode, keys: [] }),
    pageId,
  );
}
