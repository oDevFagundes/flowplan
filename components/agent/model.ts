// Shapes and texts the agent page's tabs share (components/agent/).
import type { Agent, ToolGroup, ToolMode } from "@/lib/agents/types";
import type { FeatureModule } from "@/lib/feature-modules";

export type T = (de: string, en: string) => string;

// What an agent page carries when it opens (lib/agents/store.ts agentView).
export type AgentPayload = Agent & {
  editable: boolean;
  usable: boolean;
  unusableReason: string | null;
  modulesOff: boolean;
  ownerName: string | null;
  accessNames: string[];
  runCount: number;
};

export type PageRef = { id: string; title: string; kind: string; icon?: string; space_id: string | null; parent_id: string | null };
export type SpaceRef = { id: string; name: string };

// The tool groups as Setup shows them (design §2): which tools each holds,
// which modes it offers, and the module that has to be on.
export type GroupInfo = { id: ToolGroup; kind: "read" | "change" | "run"; tools: string; module?: FeatureModule };
export const GROUPS: GroupInfo[] = [
  { id: "read", kind: "read", tools: "search · read_page · query_database · get_record" },
  { id: "tests", kind: "read", tools: "list_test_runs · test_run_report · list_test_cases", module: "testplans" },
  { id: "records", kind: "change", tools: "create_record · update_record" },
  { id: "pages", kind: "change", tools: "create_page · append_to_page · update_page" },
  { id: "comments", kind: "change", tools: "add_comment" },
  { id: "workflows", kind: "run", tools: "run_workflow", module: "workflows" },
];
export function groupName(id: ToolGroup, t: T) {
  switch (id) {
    case "read":
      return t("Seiten suchen und lesen, Datenbanken abfragen", "Search and read pages, query databases");
    case "tests":
      return t("Testläufe und Berichte", "Test runs and reports");
    case "records":
      return t("Einträge anlegen und ändern", "Create and update records");
    case "pages":
      return t("Seiten schreiben", "Write pages");
    case "comments":
      return t("Kommentieren", "Comment");
    case "workflows":
      return t("Workflows starten", "Start workflows");
  }
}
export function groupHint(id: ToolGroup, t: T) {
  switch (id) {
    case "read":
      return t("Volltext- und semantische Suche in seinem Kontext; Einträge filtern und lesen.", "Full text and semantic search in its context; filters and reads records.");
    case "tests":
      return t("Nur solange das Modul Testpläne eingeschaltet ist.", "Only while the Test plans module is on.");
    case "records":
      return t("Feldberechtigungen gelten.", "Field permissions apply.");
    case "pages":
      return t("Neue Seiten und Text am Ende einer Seite, mit Versionen.", "New pages and text at the end of a page, with versions.");
    case "comments":
      return t("Gezeichnet als der Agent, im Namen der Person.", "Signed as the agent, on behalf of the person.");
    case "workflows":
      return t("Nur Workflows, die die Person starten darf.", "Only workflows the person may start.");
  }
}
export function modeName(mode: ToolMode, t: T) {
  return mode === "allowed" ? t("Erlaubt", "Allowed") : mode === "ask" ? t("Fragt zuerst", "Ask first") : t("Aus", "Off");
}

export function statusText(status: Agent["status"], t: T) {
  return status === "active" ? t("Aktiv", "Active") : status === "paused" ? t("Pausiert", "Paused") : t("Entwurf", "Draft");
}
export const statusTone = (status: Agent["status"]) => (status === "active" ? ("ok" as const) : status === "paused" ? ("warn" as const) : ("off" as const));

// One line about what the agent may change: the header's approval summary.
export function approvalSummary(agent: Pick<Agent, "tools">, t: T) {
  const change = GROUPS.filter((g) => g.kind !== "read").map((g) => agent.tools[g.id] ?? "off");
  if (change.every((m) => m === "off")) return t("Liest nur, ändert nichts", "Only reads, changes nothing");
  if (change.some((m) => m === "allowed")) return t("Ändert manches ohne zu fragen", "Makes some changes without asking");
  return t("Fragt, bevor es etwas ändert", "Asks before changing anything");
}

// The context in a few words: the header and the composer's chips.
export function contextLabels(agent: Pick<Agent, "context" | "spaceId">, pages: PageRef[], spaces: SpaceRef[], t: T) {
  const spaceName = (id: string) => spaces.find((s) => s.id === id)?.name ?? t("Bereich", "Space");
  const pageTitle = (id: string) => pages.find((p) => p.id === id)?.title ?? t("Seite", "Page");
  if (agent.context.mode === "pages") return agent.context.pageIds.map(pageTitle);
  if (agent.context.mode === "spaces") return [spaceName(agent.spaceId), ...agent.context.spaceIds.map(spaceName)];
  return [spaceName(agent.spaceId)];
}
export function contextSummary(agent: Pick<Agent, "context" | "spaceId">, pages: PageRef[], spaces: SpaceRef[], t: T) {
  const labels = contextLabels(agent, pages, spaces, t);
  if (agent.context.mode === "pages")
    return labels.length === 1 ? t(`Kennt „${labels[0]}“`, `Knows “${labels[0]}”`) : t(`Kennt ${labels.length} ausgewählte Seiten`, `Knows ${labels.length} selected pages`);
  if (agent.context.mode === "spaces" && labels.length > 1)
    return t(`Kennt ${labels[0]} und ${labels.length - 1} weitere Bereiche`, `Knows ${labels[0]} and ${labels.length - 1} more spaces`);
  return t(`Kennt den Bereich ${labels[0]}`, `Knows the ${labels[0]} space`);
}

// A tool call's input in a few words: what it looked for or where.
export function describeInput(input: unknown, pages: PageRef[]): string {
  if (!input || typeof input !== "object") return "";
  const args = input as Record<string, unknown>;
  const title = (v: unknown) => (typeof v === "string" ? (pages.find((p) => p.id === v)?.title ?? "") : "");
  const parts: string[] = [];
  for (const key of ["databaseId", "pageId", "parentId"]) {
    const name = title(args[key]);
    if (name) parts.push(name);
  }
  for (const key of ["query", "name", "title", "status"]) if (typeof args[key] === "string" && args[key]) parts.push(String(args[key]));
  if (args.properties && typeof args.properties === "object") {
    const first = Object.values(args.properties as Record<string, unknown>).find((v) => typeof v === "string");
    if (first) parts.push(String(first));
  }
  return parts.join(" · ").slice(0, 140);
}

// A run's outcome as the Activity tab shows it (agent-conversations "Tool loop", "Stop an answer").
export function outcomeText(status: string, t: T) {
  switch (status) {
    case "running":
      return t("Läuft", "Running");
    case "done":
      return t("Fertig", "Done");
    case "limit":
      return t("Gestoppt: Schrittlimit", "Stopped: step limit");
    case "stopped":
      return t("Von der Person gestoppt", "Stopped by person");
    default:
      return t("Fehler", "Error");
  }
}
export function triggerText(trigger: string, t: T) {
  switch (trigger) {
    case "chat":
      return t("Chat", "chat");
    case "mention":
      return t("@Erwähnung", "@mention");
    case "ask":
      return t("KI fragen", "Ask AI");
    case "schedule":
      return t("Zeitplan", "Schedule");
    case "workflow":
      return t("Workflow", "Workflow");
    default:
      return "MCP";
  }
}

// A link an answer may carry to a Flowplan page or record.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export function flowplanLink(href: string): { pageId: string; rowId?: string } | null {
  const page = new RegExp(`(?:[#&?]page=|flowplan://page/)(${UUID})`, "i").exec(href)?.[1];
  if (!page) return null;
  const row = new RegExp(`[#&?]row=(${UUID})`, "i").exec(href)?.[1];
  return { pageId: page, ...(row ? { rowId: row } : {}) };
}

export const formatTokens = (n: number, locale: string) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toLocaleString(locale, { maximumFractionDigits: 1 })} M` : n >= 10_000 ? `${Math.round(n / 1000).toLocaleString(locale)} k` : n.toLocaleString(locale);
