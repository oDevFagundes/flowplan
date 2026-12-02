"use client";
// The Chat tab of an agent page (openspec add-agents task 5.2;
// agent-conversations): the person's conversations, the thread with each
// answer's steps, its citations, the suggested changes to pick, apply or
// discard, the changes it made with Undo, and the composer with the
// context, Stop and suggested prompts.
//
// A turn streams from POST /api/agents/{pageId}/chat (Server-Sent Events:
// run, step, text, suggestion, done, error). When it ends, the stored
// conversation replaces what was streamed: its answer has citations to
// pages no tool returned unlinked (lib/agents/follower.ts). A turn still
// running when the page opens is followed again (GET …/runs/{id}/events).
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, ArrowCounterClockwise, CaretRight, Check, CheckCircle, Info, Plus, Robot, Stop, Sparkle, Stack, Warning, WarningCircle, X } from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api, ApiError } from "../ui";
import { AiMarkdown } from "../ai-markdown";
import { localizedMessage } from "@/lib/i18n-errors";
import { pageLocationHash } from "@/lib/page-location";
import type { ChatRun, ChatStep, ChatSuggestion } from "@/lib/agents/views";
import { contextLabels, describeInput, flowplanLink, GROUPS, groupName, modeName, type AgentPayload, type PageRef, type SpaceRef } from "./model";
import { useHiddenModules } from "@/lib/feature-modules-client";
import { moduleShownIn } from "@/lib/feature-modules";

type Message = { id: string; role: "user" | "assistant"; content: string; runId: string | null; createdAt: number };
type Conversation = { id: string; title: string; messages: Message[]; runs: Record<string, ChatRun> };
type LiveStep = { callId: string; tool: string; input?: unknown; status: "running" | "ok" | "error" };
type Live = { runId: string | null; question: string; text: string; steps: LiveStep[]; suggestions: { suggestionId: string; tool: string; summary: string }[]; error: string | null };

export type AgentChatProps = {
  agent: AgentPayload;
  pages: PageRef[];
  spaces: SpaceRef[];
  me: { id: string; name: string };
  onOpen: (pageId: string, rowId?: string) => void;
  onError: (error: unknown) => void;
};

// Server-Sent Events of a fetch response, one at a time.
async function* events(res: Response, signal: AbortSignal) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        let id = 0,
          data = "";
        for (const line of chunk.split("\n")) {
          if (line.startsWith("id: ")) id = Number(line.slice(4)) || 0;
          else if (line.startsWith("data: ")) data += line.slice(6);
        }
        if (!data) continue;
        try {
          yield { id, event: JSON.parse(data) as Record<string, unknown> & { type: string } };
        } catch {}
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

export default function AgentChat({ agent, pages, spaces, me, onOpen, onError }: AgentChatProps) {
  const t = useT();
  const locale = useLocale();
  const pageId = agent.pageId;
  const hidden = useHiddenModules();
  const [list, setList] = useState<{ id: string; title: string; updatedAt: number }[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const followed = useRef<string | null>(null);
  const threadEnd = useRef<HTMLDivElement | null>(null);
  const running = !!live && !live.error;
  const usable = agent.usable;

  const loadList = useCallback(async () => {
    const answer = await api<{ conversations: { id: string; title: string; updatedAt: number }[] }>(`/api/agents/${pageId}/conversations`);
    setList(answer.conversations);
    return answer.conversations;
  }, [pageId]);
  const loadConversation = useCallback(
    async (id: string) => {
      const answer = await api<Conversation>(`/api/agents/${pageId}/conversations/${id}`);
      setConversation(answer);
      return answer;
    },
    [pageId],
  );

  // Follows a turn's events until done or error, then shows the stored conversation.
  const follow = useCallback(
    async (res: Response, question: string, conversationId: string | null, controller: AbortController) => {
      let conv = conversationId;
      let state: Live = { runId: null, question, text: "", steps: [], suggestions: [], error: null };
      const set = (next: Partial<Live>) => {
        state = { ...state, ...next };
        setLive(state);
      };
      set({});
      let ended = false;
      for await (const { event } of events(res, controller.signal)) {
        switch (event.type) {
          case "run":
            conv = String(event.conversationId);
            set({ runId: String(event.runId) });
            followed.current = String(event.runId);
            setCurrent(conv);
            break;
          case "step": {
            const callId = String(event.callId);
            const known = state.steps.find((s) => s.callId === callId);
            const status = event.status as LiveStep["status"];
            set({
              steps: known
                ? state.steps.map((s) => (s.callId === callId ? { ...s, status } : s))
                : [...state.steps, { callId, tool: String(event.tool), input: event.input, status }],
            });
            break;
          }
          case "text":
            set({ text: event.full ? String(event.text) : state.text + String(event.text) });
            break;
          case "suggestion":
            set({ suggestions: [...state.suggestions, { suggestionId: String(event.suggestionId), tool: String(event.tool), summary: String(event.summary) }] });
            break;
          case "done":
            ended = true;
            break;
          case "error":
            ended = true;
            set({ error: String(event.message || "") });
            break;
        }
        if (ended) break;
      }
      if (controller.signal.aborted) return;
      if (conv) {
        await loadConversation(conv).catch(onError);
        await loadList().catch(() => {});
      }
      // A failed turn: its message instead of the live answer (the stored
      // conversation shows its steps and suggestions).
      if (state.error) setNotice(localizedMessage(state.error, locale));
      setLive(null);
    },
    [loadConversation, loadList, onError, locale],
  );

  // The latest conversation when the tab opens; a turn still running is followed again.
  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const conversations = await loadList();
        if (gone || !conversations.length) return;
        setCurrent(conversations[0].id);
      } catch (error) {
        onError(error);
      }
    })();
    return () => {
      gone = true;
      abort.current?.abort();
    };
  }, [loadList, onError]);
  useEffect(() => {
    if (!current || live) return;
    if (conversation?.id === current) return;
    void loadConversation(current).catch(onError);
  }, [current, conversation?.id, live, loadConversation, onError]);
  useEffect(() => {
    if (!conversation || live) return;
    const last = conversation.messages.at(-1);
    const runId = last?.role === "user" ? last.runId : null;
    if (!runId || conversation.runs[runId]?.status !== "running" || followed.current === runId) return;
    followed.current = runId;
    const controller = new AbortController();
    abort.current = controller;
    void fetch(`/api/agents/${pageId}/runs/${runId}/events`, { signal: controller.signal, cache: "no-store" })
      .then((res) => (res.ok ? follow(res, last!.content, conversation.id, controller) : undefined))
      .catch(() => {});
  }, [conversation, live, pageId, follow]);
  useEffect(() => {
    threadEnd.current?.scrollIntoView?.({ block: "nearest" });
  }, [live?.text, live?.steps.length, conversation?.messages.length]);

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || running || !usable) return;
    setNotice(null);
    setMessage("");
    const controller = new AbortController();
    abort.current = controller;
    setLive({ runId: null, question, text: "", steps: [], suggestions: [], error: null });
    try {
      const res = await fetch(`/api/agents/${pageId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: question, ...(current ? { conversationId: current } : {}) }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        // Refused before the run started: access, AI switches, quota, limits, unavailable.
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setLive(null);
        setMessage(question);
        setNotice(localizedMessage(body.error || t("Der Agent konnte nicht antworten.", "The agent could not answer."), locale));
        return;
      }
      await follow(res, question, current, controller);
    } catch (error) {
      if (controller.signal.aborted) return;
      setLive(null);
      setMessage(question);
      onError(error);
    }
  };
  const stop = async () => {
    const runId = live?.runId;
    if (!runId) return;
    try {
      await api(`/api/agents/${pageId}/runs/${runId}/stop`, {});
    } catch (error) {
      onError(error);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void send(message);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(message);
    }
  };
  const newConversation = () => {
    if (running) return;
    followed.current = null;
    setCurrent(null);
    setConversation(null);
    setLive(null);
    setNotice(null);
  };

  const renderLink = useCallback(
    (href: string, label: ReactNode[], key: string) => {
      const target = flowplanLink(href);
      if (!target) return null;
      return (
        <a
          key={key}
          className="agent-cite"
          href={pageLocationHash(target)}
          onClick={(e) => {
            e.preventDefault();
            onOpen(target.pageId, target.rowId);
          }}
        >
          {label}
        </a>
      );
    },
    [onOpen],
  );

  const shownGroups = GROUPS.filter((g) => moduleShownIn(hidden, g.module) && agent.tools[g.id] !== "off");
  const chips = contextLabels(agent, pages, spaces, t).slice(0, 3);
  const prompts = useMemo(() => {
    const out = [t("Was hat sich in letzter Zeit geändert?", "What changed recently?"), t("Fasse den aktuellen Stand zusammen.", "Summarize where things stand.")];
    if (agent.tools.tests !== "off" && moduleShownIn(hidden, "testplans")) out.unshift(t("Welche Fälle sind im letzten Lauf fehlgeschlagen?", "Which cases failed in the last run?"));
    if (agent.tools.records !== "off") out.push(t("Welche offenen Einträge brauchen Aufmerksamkeit?", "Which open records need attention?"));
    return out.slice(0, 3);
  }, [agent.tools, hidden, t]);
  const who = agent.access.mode === "selected" && agent.accessNames.length ? agent.accessNames.join(", ") : null;

  return (
    <div className="agent-chat">
      <div className="agent-chat-main">
        <div className="agent-thread" aria-live="polite">
          {!conversation?.messages.length && !live && (
            <div className="agent-empty">
              <Robot size={28} aria-hidden />
              <p>{agent.description || t("Stell dem Agenten eine Frage zu seinem Kontext.", "Ask the agent a question about its context.")}</p>
            </div>
          )}
          {conversation?.messages.map((m) =>
            m.role === "user" ? (
              <PersonMessage key={m.id} name={me.name} text={m.content} at={m.createdAt} locale={locale} />
            ) : (
              <AgentMessage key={m.id} name={agent.name} at={m.createdAt} locale={locale}>
                {m.runId && conversation.runs[m.runId] && <Steps steps={conversation.runs[m.runId].steps} pages={pages} />}
                <AiMarkdown text={m.content} renderLink={renderLink} />
                {m.runId && conversation.runs[m.runId] && (
                  <RunChanges
                    run={conversation.runs[m.runId]}
                    pages={pages}
                    onOpen={onOpen}
                    onError={onError}
                    onChanged={() => void loadConversation(conversation.id).catch(onError)}
                  />
                )}
                {m.runId && conversation.runs[m.runId] && <RunEnd run={conversation.runs[m.runId]} />}
              </AgentMessage>
            ),
          )}
          {conversation &&
            // A turn that ended without an answer (stopped early, failed): its steps and suggestions.
            Object.values(conversation.runs)
              .filter((r) => r.status !== "running" && !conversation.messages.some((m) => m.role === "assistant" && m.runId === r.id))
              .map((r) => (
                <AgentMessage key={`run-${r.id}`} name={agent.name} locale={locale}>
                  <Steps steps={r.steps} pages={pages} />
                  <RunChanges run={r} pages={pages} onOpen={onOpen} onError={onError} onChanged={() => void loadConversation(conversation.id).catch(onError)} />
                  <RunEnd run={r} />
                </AgentMessage>
              ))}
          {live && (
            <>
              {!conversation?.messages.some((m) => m.runId === live.runId && m.role === "user") && <PersonMessage name={me.name} text={live.question} locale={locale} />}
              <AgentMessage name={agent.name} locale={locale} busy={running}>
                {live.steps.length > 0 && (
                  <details className="agent-steps" open>
                    <summary>
                      <CaretRight size={13} className="agent-steps-caret" aria-hidden />
                      {t(`${live.steps.length} Werkzeuge benutzt`, `Used ${live.steps.length} tools`)}
                    </summary>
                    <ol>
                      {live.steps.map((s) => (
                        <li key={s.callId}>
                          <StepIcon status={s.status === "running" ? "running" : s.status === "ok" ? "ok" : "error"} />
                          <code>{s.tool}</code> <span>{describeInput(s.input, pages)}</span>
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
                {live.text ? <AiMarkdown text={live.text} renderLink={renderLink} /> : running && <p className="agent-typing">{t("Denkt nach …", "Thinking …")}</p>}
                {live.suggestions.length > 0 && (
                  <div className="agent-proposal">
                    <div className="agent-proposal-head">
                      <Sparkle size={15} aria-hidden /> {t("Vorgeschlagene Änderungen", "Suggested changes")}
                    </div>
                    {live.suggestions.map((s) => (
                      <div key={s.suggestionId} className="agent-proposal-row">
                        <div className="agent-proposal-what">{s.summary}</div>
                      </div>
                    ))}
                  </div>
                )}
                {live.error && (
                  <p className="agent-error" role="alert">
                    <WarningCircle size={15} aria-hidden /> {localizedMessage(live.error, locale)}
                  </p>
                )}
              </AgentMessage>
            </>
          )}
          <div ref={threadEnd} />
        </div>
        {notice && (
          <p className="agent-error" role="alert">
            <WarningCircle size={15} aria-hidden /> {notice}
          </p>
        )}
        {!usable && (
          <p className="agent-note" role="note">
            {who
              ? t(`Diesen Agenten dürfen nur diese Personen und Gruppen nutzen: ${who}.`, `Only these people and groups may use this agent: ${who}.`)
              : agent.unusableReason
                ? localizedMessage(agent.unusableReason, locale)
                : t("Du kannst diesen Agenten nicht nutzen.", "You cannot use this agent.")}
          </p>
        )}
        <form className="agent-composer" onSubmit={submit}>
          <label htmlFor={`agent-ask-${pageId}`} className="sr-only">
            {t("Nachricht", "Message")}
          </label>
          <textarea
            id={`agent-ask-${pageId}`}
            rows={2}
            value={message}
            disabled={!usable}
            placeholder={t(`${agent.name} fragen …`, `Ask ${agent.name} …`)}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={onKey}
          />
          <div className="agent-composer-bar">
            {chips.map((c, i) => (
              <span key={`${c}-${i}`} className="agent-chip">
                <Stack size={13} aria-hidden /> {c}
              </span>
            ))}
            {running ? (
              <button type="button" className="button compact agent-send" onClick={() => void stop()} disabled={!live?.runId}>
                <Stop size={15} aria-hidden /> {t("Stopp", "Stop")}
              </button>
            ) : (
              <button type="submit" className="button compact primary agent-send" disabled={!usable || !message.trim()}>
                <ArrowUp size={15} aria-hidden /> {t("Senden", "Send")}
              </button>
            )}
          </div>
        </form>
      </div>
      <aside className="agent-aside">
        <div>
          <div className="agent-aside-head">
            <h3>{t("Unterhaltungen", "Conversations")}</h3>
            <button type="button" className="icon-button" aria-label={t("Neue Unterhaltung", "New conversation")} title={t("Neue Unterhaltung", "New conversation")} disabled={running} onClick={newConversation}>
              <Plus size={15} aria-hidden />
            </button>
          </div>
          {list && list.length > 0 ? (
            <ul className="agent-conversations">
              {list.slice(0, 12).map((c) => (
                <li key={c.id}>
                  <button type="button" aria-current={c.id === current ? "true" : undefined} disabled={running} onClick={() => setCurrent(c.id)}>
                    {c.title || t("Ohne Titel", "Untitled")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="agent-muted">{t("Noch keine Unterhaltung.", "No conversation yet.")}</p>
          )}
        </div>
        {usable && (
          <div>
            <h3>{t("Zum Beispiel", "Try asking")}</h3>
            <div className="agent-prompts">
              {prompts.map((p) => (
                <button key={p} type="button" disabled={running} onClick={() => void send(p)}>
                  {p}
                </button>
              ))}
            </div>
          </div>
        )}
        <div>
          <h3>{t("Darf", "Can use")}</h3>
          <ul className="agent-can">
            {shownGroups.map((g) => (
              <li key={g.id}>
                <span>{groupName(g.id, t)}</span>
                <span className={`agent-mode ${agent.tools[g.id]}`}>{modeName(agent.tools[g.id], t)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="agent-notice">
          <Info size={15} aria-hidden />
          <span>{t("Er sieht nur, was du sehen darfst. Seiten „Für KI gesperrt“ bleiben draußen.", "It sees only what you may see. Pages marked “Locked for AI” stay out.")}</span>
        </div>
      </aside>
    </div>
  );
}

function time(at: number | undefined, locale: string) {
  return at ? new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) : "";
}

function PersonMessage({ name, text, at, locale }: { name: string; text: string; at?: number; locale: string }) {
  return (
    <div className="agent-msg">
      <div className="agent-av person" aria-hidden>
        {initials(name)}
      </div>
      <div className="agent-msg-body">
        <div className="agent-msg-name">
          {name} {at ? <time>{time(at, locale)}</time> : null}
        </div>
        <p className="agent-question">{text}</p>
      </div>
    </div>
  );
}

function AgentMessage({ name, at, locale, busy, children }: { name: string; at?: number; locale: string; busy?: boolean; children: ReactNode }) {
  return (
    <div className="agent-msg agent-answer" aria-busy={busy ? "true" : undefined}>
      <div className="agent-av agent" aria-hidden>
        <Robot size={16} />
      </div>
      <div className="agent-msg-body">
        <div className="agent-msg-name">
          {name} {at ? <time>{time(at, locale)}</time> : null}
        </div>
        {children}
      </div>
    </div>
  );
}

function StepIcon({ status }: { status: "running" | "ok" | "error" | "refused" | "suggested" | "applied" }) {
  if (status === "running") return <span className="agent-step-spin" aria-hidden />;
  if (status === "error" || status === "refused") return <Warning size={13} className="agent-step-bad" aria-hidden />;
  return <Check size={13} className="agent-step-ok" aria-hidden />;
}

function Steps({ steps, pages }: { steps: ChatStep[]; pages: PageRef[] }) {
  const t = useT();
  if (!steps.length) return null;
  const tools = steps.filter((s) => s.tool !== "load_skill").length;
  return (
    <details className="agent-steps">
      <summary>
        <CaretRight size={13} className="agent-steps-caret" aria-hidden />
        {t(`${tools} Werkzeuge benutzt`, `Used ${tools} tools`)}
      </summary>
      <ol>
        {steps.map((s) => (
          <li key={s.n}>
            <StepIcon status={s.outcome as "ok"} />
            <code>{s.tool}</code> <span>{s.tool === "load_skill" ? `/${(s.input as { name?: string })?.name ?? ""}${s.outcome === "refused" ? ` – ${t("nicht verfügbar", "not available")}` : ""}` : describeInput(s.input, pages)}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function RunEnd({ run }: { run: ChatRun }) {
  const t = useT();
  if (run.status === "limit") return <p className="agent-muted">{t("Das Schrittlimit ist erreicht.", "The step limit was reached.")}</p>;
  if (run.status === "stopped") return <p className="agent-muted">{t("Gestoppt.", "Stopped.")}</p>;
  if (run.status === "error")
    return (
      <p className="agent-error">
        <WarningCircle size={15} aria-hidden /> {t("Der Agent konnte nicht antworten.", "The agent could not answer.")}
      </p>
    );
  return null;
}

// The suggestions of a run to pick, apply or discard, and the changes it made.
export function RunChanges({ run, pages, onOpen, onError, onChanged }: { run: ChatRun; pages: PageRef[]; onOpen: (pageId: string, rowId?: string) => void; onError: (e: unknown) => void; onChanged: () => void }) {
  const t = useT();
  const locale = useLocale();
  const open = run.suggestions.filter((s) => s.state === "open");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(open.map((s) => s.id)));
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<Record<string, string>>({});
  useEffect(() => {
    setPicked((p) => new Set([...p].filter((id) => open.some((s) => s.id === id))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.suggestions]);
  const applied = run.steps.filter((s) => s.outcome === "applied");
  if (!run.suggestions.length && !applied.length) return null;
  const chosen = open.filter((s) => picked.has(s.id));
  const records = chosen.length > 0 && chosen.every((s) => s.tool === "create_record");
  const decide = async (action: "agent.suggestion.apply" | "agent.suggestion.discard") => {
    setBusy(true);
    const failed: Record<string, string> = {};
    // One at a time: a refused one does not stop the others.
    for (const s of chosen)
      try {
        await api("/api/command", { action, suggestionId: s.id });
      } catch (error) {
        failed[s.id] = error instanceof ApiError || error instanceof Error ? error.message : String(error);
      }
    setFailures(failed);
    setBusy(false);
    onChanged();
  };
  const undo = async (n: number) => {
    try {
      await api("/api/command", { action: "agent.undo", runId: run.id, n });
      onChanged();
    } catch (error) {
      onError(error);
    }
  };
  const title = (link: ChatSuggestion["link"]) => (link ? (pages.find((p) => p.id === link.pageId)?.title ?? t("Öffnen", "Open")) : "");
  return (
    <>
      {run.suggestions.length > 0 && (
        <div className="agent-proposal">
          <div className="agent-proposal-head">
            <Sparkle size={15} aria-hidden /> {open.length ? t("Vorgeschlagene Änderungen · warten auf dich", "Suggested changes · waiting for you") : t("Vorgeschlagene Änderungen", "Suggested changes")}
          </div>
          {run.suggestions.map((s) => (
            <div key={s.id} className={`agent-proposal-row ${s.state}`}>
              {s.state === "open" ? (
                <input
                  type="checkbox"
                  aria-label={s.summary}
                  checked={picked.has(s.id)}
                  disabled={busy}
                  onChange={(e) => setPicked((p) => (e.target.checked ? new Set([...p, s.id]) : new Set([...p].filter((x) => x !== s.id))))}
                />
              ) : s.state === "applied" ? (
                <CheckCircle size={16} className="agent-step-ok" aria-hidden />
              ) : s.state === "failed" ? (
                <WarningCircle size={16} className="agent-step-bad" aria-hidden />
              ) : (
                <X size={16} className="agent-muted" aria-hidden />
              )}
              <div>
                <div className="agent-proposal-what">{s.summary}</div>
                {s.where && <div className="agent-proposal-where">{s.where}</div>}
                {s.state === "applied" && (
                  <div className="agent-proposal-state">
                    {t("Angewendet", "Applied")}
                    {s.link && (
                      <>
                        {" · "}
                        <a
                          href={pageLocationHash({ pageId: s.link.pageId, ...(s.link.rowId ? { rowId: s.link.rowId } : {}) })}
                          onClick={(e) => {
                            e.preventDefault();
                            onOpen(s.link!.pageId, s.link!.rowId);
                          }}
                        >
                          {s.link.rowId ? t("Eintrag öffnen", "Open record") : title(s.link)}
                        </a>
                      </>
                    )}
                  </div>
                )}
                {s.state === "discarded" && <div className="agent-proposal-state">{t("Verworfen", "Discarded")}</div>}
                {(s.state === "failed" || failures[s.id]) && (
                  <div className="agent-proposal-state bad" role="alert">
                    {localizedMessage(failures[s.id] || s.error || t("Nicht angewendet.", "Not applied."), locale)}
                  </div>
                )}
              </div>
            </div>
          ))}
          {open.length > 0 && (
            <div className="agent-proposal-foot">
              <span className="agent-muted">{t("Angelegt als du, mit Versionsverlauf.", "Made as you, with version history.")}</span>
              <button type="button" className="button compact" disabled={busy || !chosen.length} onClick={() => void decide("agent.suggestion.discard")}>
                {t("Verwerfen", "Discard")}
              </button>
              <button type="button" className="button compact primary" disabled={busy || !chosen.length} onClick={() => void decide("agent.suggestion.apply")}>
                {records
                  ? chosen.length === 1
                    ? t("1 Eintrag anlegen", "Create 1 record")
                    : t(`${chosen.length} Einträge anlegen`, `Create ${chosen.length} records`)
                  : chosen.length === 1
                    ? t("1 Änderung anwenden", "Apply 1 change")
                    : t(`${chosen.length} Änderungen anwenden`, `Apply ${chosen.length} changes`)}
              </button>
            </div>
          )}
        </div>
      )}
      {applied.length > 0 && (
        <div className="agent-applied">
          <div className="agent-applied-head">{t("Gemachte Änderungen", "Changes made")}</div>
          <ul>
            {applied.map((s) => (
              <li key={s.n}>
                <CheckCircle size={15} className="agent-step-ok" aria-hidden />
                <code>{s.tool}</code>
                {s.link ? (
                  <a
                    href={pageLocationHash({ pageId: s.link.pageId, ...(s.link.rowId ? { rowId: s.link.rowId } : {}) })}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpen(s.link!.pageId, s.link!.rowId);
                    }}
                  >
                    {pages.find((p) => p.id === s.link!.pageId)?.title ?? t("Öffnen", "Open")}
                  </a>
                ) : (
                  <span>{describeInput(s.input, pages)}</span>
                )}
                {s.undo === "available" ? (
                  <button type="button" className="button compact" onClick={() => void undo(s.n)}>
                    <ArrowCounterClockwise size={14} aria-hidden /> {t("Rückgängig", "Undo")}
                  </button>
                ) : s.undo === "undone" ? (
                  <span className="agent-muted">{t("Rückgängig gemacht", "Undone")}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
