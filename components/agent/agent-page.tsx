"use client";
// An agent page (openspec add-agents, design §12): the head with what the
// agent is – status, context, model and how it handles changes – and the
// tabs Chat, Setup and Activity, routed by the address
// (#page=<id>&tab=setup|activity; Chat without a tab). The page's icon and
// title come from the page shell above, as for every page.
import "@/app/agent.css";
import { useCallback, useEffect, useState } from "react";
import { Alarm, ChatCircleText, ClockCounterClockwise, Cpu, Eye, Pause, Play, SlidersHorizontal, Stack } from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { describeSchedule } from "@/lib/agents/schedule";
import { api } from "../ui";
import { StatusBadge } from "../settings-ui";
import { pageLocationHash, parsePageLocation, type AgentTab } from "@/lib/page-location";
import { approvalSummary, contextSummary, statusText, statusTone, type AgentPayload, type PageRef, type SpaceRef } from "./model";
import AgentChat from "./agent-chat";
import AgentSetup from "./agent-setup";
import AgentActivity from "./agent-activity";

export type { AgentPayload } from "./model";

export type AgentPageProps = {
  agent: AgentPayload;
  // The page may be changed here (edit rights, not locked, module on).
  editable: boolean;
  pages: PageRef[];
  spaces: SpaceRef[];
  me: { id: string; name: string };
  onOpen: (pageId: string, rowId?: string) => void;
  onReload: () => void | Promise<void>;
  onError: (error: unknown) => void;
};

function tabOf(pageId: string): AgentTab {
  if (typeof location === "undefined") return "chat";
  const here = parsePageLocation(location.hash);
  return here?.pageId === pageId && here.tab ? here.tab : "chat";
}

export default function AgentPage(props: AgentPageProps) {
  const t = useT();
  const locale = useLocale();
  const { agent } = props;
  const pageId = agent.pageId;
  const [tab, setTabState] = useState<AgentTab>(() => tabOf(pageId));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const follow = () => setTabState(tabOf(pageId));
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [pageId]);
  const manage = agent.editable && props.editable && !agent.modulesOff;
  // Activity is for editors of the agent (agent-conversations "Activity and audit").
  const tabs: { id: AgentTab; label: string; icon: typeof ChatCircleText; count?: number }[] = [
    { id: "chat", label: t("Chat", "Chat"), icon: ChatCircleText },
    { id: "setup", label: t("Setup", "Setup"), icon: SlidersHorizontal },
    ...(agent.editable ? [{ id: "activity" as const, label: t("Aktivität", "Activity"), icon: ClockCounterClockwise, count: agent.runCount }] : []),
  ];
  const shown = tabs.some((x) => x.id === tab) ? tab : "chat";
  const setTab = useCallback(
    (next: AgentTab) => {
      setTabState(next);
      const hash = pageLocationHash(next === "chat" ? { pageId } : { pageId, tab: next });
      if (location.hash !== hash) location.hash = hash;
    },
    [pageId],
  );
  const setStatus = async (action: "agent.activate" | "agent.pause") => {
    setBusy(true);
    try {
      await api("/api/command", { action, pageId });
      await props.onReload();
    } catch (error) {
      props.onError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="agent-page">
      <header className="agent-head">
        <div className="agent-head-main">
          <span className="agent-kind-tag">
            {t("Agent", "Agent")} · <span className="agent-handle">@{agent.handle}</span>
          </span>
          {agent.description && <p className="agent-description">{agent.description}</p>}
          <div className="agent-head-meta">
            <StatusBadge tone={statusTone(agent.status)}>{statusText(agent.status, t)}</StatusBadge>
            <span>
              <Stack size={15} aria-hidden /> {contextSummary(agent, props.pages, props.spaces, t)}
            </span>
            <span>
              <Cpu size={15} aria-hidden /> {agent.model || t("Standardmodell von personal-agents", "personal-agents' default model")}
            </span>
            <span>
              <Eye size={15} aria-hidden /> {approvalSummary(agent, t)}
            </span>
            {agent.triggers.schedule && (
              <span className="agent-head-schedule" title={agent.triggers.schedule.task}>
                <Alarm size={15} aria-hidden /> {describeSchedule(agent.triggers.schedule, t, locale)}
                {agent.status !== "active" && ` · ${t("läuft erst, wenn er aktiv ist", "runs once it is active")}`}
              </span>
            )}
          </div>
        </div>
        {manage && (
          <div className="agent-head-actions">
            {agent.status === "active" ? (
              <button type="button" className="button compact" disabled={busy} onClick={() => void setStatus("agent.pause")}>
                <Pause size={15} aria-hidden /> {t("Pausieren", "Pause")}
              </button>
            ) : (
              <button type="button" className="button compact primary" disabled={busy} onClick={() => void setStatus("agent.activate")}>
                <Play size={15} aria-hidden /> {t("Aktivieren", "Activate")}
              </button>
            )}
          </div>
        )}
      </header>
      {agent.modulesOff ? (
        <p className="agent-note" role="status">
          {t("Agenten sind auf dieser Instanz ausgeschaltet. Setup und frühere Unterhaltungen bleiben lesbar.", "Agents are switched off on this instance. Setup and past conversations stay readable.")}
        </p>
      ) : agent.updatedVia === "token" && agent.status === "draft" ? (
        <p className="agent-note" role="note">
          {t("Die letzte Version kam von einem API-Client und muss geprüft werden.", "The latest version came from an API client and needs review.")}
        </p>
      ) : null}
      <div className="agent-tabs" role="tablist" aria-label={t("Ansicht", "View")}>
        {tabs.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            id={`agent-tab-${x.id}-${pageId}`}
            aria-selected={shown === x.id}
            aria-controls={`agent-panel-${pageId}`}
            onClick={() => setTab(x.id)}
          >
            <x.icon size={16} aria-hidden />
            {x.label}
            {!!x.count && <span className="agent-tab-count">{x.count}</span>}
          </button>
        ))}
      </div>
      <section className="agent-panel" role="tabpanel" id={`agent-panel-${pageId}`} aria-labelledby={`agent-tab-${shown}-${pageId}`}>
        {shown === "setup" ? (
          <AgentSetup {...props} manage={manage} onTestInChat={() => setTab("chat")} />
        ) : shown === "activity" ? (
          <AgentActivity agent={agent} pages={props.pages} onOpen={props.onOpen} onError={props.onError} />
        ) : (
          <AgentChat agent={agent} pages={props.pages} spaces={props.spaces} me={props.me} onOpen={props.onOpen} onError={props.onError} />
        )}
      </section>
    </div>
  );
}
