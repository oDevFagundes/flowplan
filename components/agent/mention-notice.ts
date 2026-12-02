// What a saved comment did with the agents it mentions (openspec add-agents
// §9): who replies shortly, and why one did not start.
import type { MentionOutcome } from "@/lib/agents/mentions";

export type T = (de: string, en: string) => string;

const REASONS: Record<string, (t: T) => string> = {
  module: (t) => t("Agenten sind auf dieser Instanz ausgeschaltet.", "Agents are turned off on this instance."),
  inactive: (t) => t("Der Agent ist nicht aktiv.", "The agent is not active."),
  trigger: (t) => t("Erwähnungen sind für diesen Agenten ausgeschaltet.", "Mentions are turned off for this agent."),
  access: (t) => t("Du darfst diesen Agenten nicht nutzen.", "You may not use this agent."),
  context: (t) => t("Diese Seite liegt außerhalb des Kontexts des Agenten.", "This page is outside the agent's context."),
  ai: (t) => t("Diese Seite ist für die KI gesperrt.", "This page is locked for AI."),
  limit: (t) => t("Zu viele Nachrichten an diesen Agenten in der letzten Stunde.", "Too many messages to this agent in the last hour."),
  max: (t) => t("Höchstens 3 Agenten pro Kommentar.", "At most 3 agents per comment."),
  guest: (t) => t("Gäste können keine Agenten erwähnen.", "Guests cannot mention agents."),
};

// What a saved comment did with the agents it mentions, as one line.
export function mentionNotice(agents: MentionOutcome[] | undefined, t: T): string | null {
  if (!agents?.length) return null;
  return agents
    .map((a) => {
      if (a.queued) return t(`@${a.handle} antwortet gleich.`, `@${a.handle} will reply shortly.`);
      const why = REASONS[a.reason || ""]?.(t) ?? t("Nicht gestartet.", "Not started.");
      return t(`@${a.handle} wurde nicht gestartet: ${why}`, `@${a.handle} was not started: ${why}`);
    })
    .join(" ");
}
export const mentionRefused = (agents: MentionOutcome[] | undefined) => !!agents?.some((a) => !a.queued);
