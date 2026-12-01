"use client";
// An agent page (openspec add-agents). Phase 1, group 1: the page opens
// with its identity, status and – while agents are switched off or the
// person may not use it – the note why. The Chat, Setup and Activity tabs
// come with groups 5–7 (design §12).
import { Robot } from "@phosphor-icons/react";
import { useT } from "../i18n";
import type { AgentStatus } from "@/lib/agents/types";

export type AgentPayload = {
  pageId: string;
  name: string;
  handle: string;
  description: string;
  status: AgentStatus;
  model: string | null;
  version: number;
  updatedVia: "browser" | "token";
  editable: boolean;
  usable: boolean;
  unusableReason: string | null;
  modulesOff: boolean;
};

export default function AgentPage({ agent }: { agent: AgentPayload }) {
  const t = useT();
  const status =
    agent.status === "active" ? t("Aktiv", "Active") : agent.status === "paused" ? t("Pausiert", "Paused") : t("Entwurf", "Draft");
  return (
    <div className="agent-page">
      <header className="agent-page-header">
        <Robot size={28} aria-hidden />
        <div>
          <div className="agent-page-handle">@{agent.handle}</div>
          <span className={`agent-page-status agent-page-status-${agent.status}`}>{status}</span>
        </div>
      </header>
      {agent.description && <p className="agent-page-description">{agent.description}</p>}
      {agent.modulesOff ? (
        <p className="agent-page-note" role="status">
          {t("Agenten sind auf dieser Instanz ausgeschaltet. Setup und frühere Unterhaltungen bleiben lesbar.", "Agents are switched off on this instance. Setup and past conversations stay readable.")}
        </p>
      ) : !agent.usable && agent.unusableReason ? (
        <p className="agent-page-note" role="status">{agent.unusableReason}</p>
      ) : null}
      {agent.updatedVia === "token" && agent.status === "draft" && (
        <p className="agent-page-note">{t("Die letzte Version kam von einem API-Client und muss geprüft werden.", "The latest version came from an API client and needs review.")}</p>
      )}
    </div>
  );
}
