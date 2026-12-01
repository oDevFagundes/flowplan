// The shapes of an agent's setup (openspec add-agents, design §1), shared by
// the store, the tool catalogue and the MCP guard. No database access here:
// lib/tools/catalog.ts imports it.

// Tool groups (design §2). Read groups offer Off and Allowed; change groups
// Off, Ask first and Allowed; the run group starts workflows.
export const TOOL_GROUPS = ["read", "tests", "records", "pages", "comments", "workflows"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];
export const READ_GROUPS: readonly ToolGroup[] = ["read", "tests"];
export const CHANGE_GROUPS: readonly ToolGroup[] = ["records", "pages", "comments"];
export const RUN_GROUPS: readonly ToolGroup[] = ["workflows"];
export type ToolMode = "off" | "ask" | "allowed";
export type ToolModes = Record<ToolGroup, ToolMode>;
// A new agent: read tools Allowed, change tools Ask first, run tools Off.
export const DEFAULT_TOOL_MODES: ToolModes = { read: "allowed", tests: "allowed", records: "ask", pages: "ask", comments: "ask", workflows: "off" };

export type AgentContext = { mode: "space" | "pages" | "spaces"; pageIds: string[]; spaceIds: string[] };
export type AgentAccess = { mode: "readers" | "editors" | "selected"; keys: string[] };
export type AgentTriggers = {
  chat: boolean;
  mention: boolean;
  schedule: { cron: string; tz: string; task: string } | null;
  workflow: boolean;
  mcp: boolean;
};
export const DEFAULT_TRIGGERS: AgentTriggers = { chat: true, mention: false, schedule: null, workflow: false, mcp: false };
export type AgentStatus = "draft" | "active" | "paused";
export type AgentTrigger = "chat" | "mention" | "ask" | "schedule" | "workflow" | "mcp";
export const STEP_LIMITS = [5, 10, 25] as const;

export type Agent = {
  pageId: string;
  workspaceId: string;
  spaceId: string;
  name: string;
  handle: string;
  description: string;
  instructions: string;
  context: AgentContext;
  model: string | null;
  stepLimit: number;
  tools: ToolModes;
  triggers: AgentTriggers;
  access: AgentAccess;
  status: AgentStatus;
  ownerId: string | null;
  version: number;
  updatedAt: number;
  updatedBy: string | null;
  updatedVia: "browser" | "token";
};
