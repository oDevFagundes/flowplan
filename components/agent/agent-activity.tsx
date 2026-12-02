"use client";
// The Activity tab of an agent page (openspec add-agents task 7.2;
// agent-conversations "Activity and audit"), for editors of the agent: the
// totals of the last 30 days, the runs, and a run with each tool call's
// input and result – results from pages or records the viewer may not read
// are hidden with a note.
import { useEffect, useState } from "react";
import { ArrowLeft, EyeSlash } from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api } from "../ui";
import { ResponsiveTable } from "../settings-ui";
import { localizedMessage } from "@/lib/i18n-errors";
import { describeInput, formatTokens, outcomeText, triggerText, type AgentPayload, type PageRef } from "./model";
import type { ChatSuggestion } from "@/lib/agents/views";

type RunRow = {
  id: string;
  trigger: string;
  status: string;
  startedAt: number;
  finishedAt: number | null;
  tokens: number;
  model: string;
  person: string | null;
  request: string;
  tools: number;
  applied: number;
  open: number;
};
type Activity = { totals: { conversations: number; runs: number; applied: number; waiting: number; tokens: number }; runs: RunRow[] };
type RunDetail = {
  id: string;
  trigger: string;
  status: string;
  model: string;
  person: string | null;
  version: number;
  startedAt: number;
  finishedAt: number | null;
  tokensIn: number;
  tokensOut: number;
  error: string | null;
  request: string | null;
  answer: string | null;
  steps: { n: number; tool: string; input: unknown; mode: string; outcome: string; ms: number; result: string | null; hidden: boolean }[];
  suggestions: ChatSuggestion[];
};

export default function AgentActivity({ agent, pages, onError }: { agent: AgentPayload; pages: PageRef[]; onOpen: (pageId: string, rowId?: string) => void; onError: (e: unknown) => void }) {
  const t = useT();
  const locale = useLocale();
  const [activity, setActivity] = useState<Activity | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  useEffect(() => {
    void api<Activity>(`/api/agents/${agent.pageId}/activity`).then(setActivity, onError);
  }, [agent.pageId, agent.runCount, onError]);
  if (runId) return <RunView pageId={agent.pageId} runId={runId} pages={pages} onBack={() => setRunId(null)} onError={onError} />;
  if (!activity) return <p className="agent-muted">{t("Lädt …", "Loading …")}</p>;
  const when = (at: number) => new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const outcome = (r: RunRow) =>
    r.open ? (
      <span className="agent-out wait">{r.open === 1 ? t("1 Vorschlag", "1 suggestion") : t(`${r.open} Vorschläge`, `${r.open} suggestions`)}</span>
    ) : r.status === "done" ? (
      <span className="agent-out done">{r.applied ? (r.applied === 1 ? t("1 Änderung", "1 change") : t(`${r.applied} Änderungen`, `${r.applied} changes`)) : t("Geantwortet", "Replied")}</span>
    ) : (
      <span className={`agent-out ${r.status === "running" ? "wait" : "err"}`}>{outcomeText(r.status, t)}</span>
    );
  return (
    <div className="agent-activity">
      <div className="agent-stats">
        <div className="agent-stat">
          <b>{activity.totals.conversations.toLocaleString(locale)}</b>
          <small>{t("Unterhaltungen, letzte 30 Tage", "Conversations, last 30 days")}</small>
        </div>
        <div className="agent-stat">
          <b>{activity.totals.applied.toLocaleString(locale)}</b>
          <small>{t("Angewendete Änderungen", "Changes applied")}</small>
        </div>
        <div className="agent-stat">
          <b>{activity.totals.waiting.toLocaleString(locale)}</b>
          <small>{t("Wartende Vorschläge", "Suggestions waiting")}</small>
        </div>
        <div className="agent-stat">
          <b>{formatTokens(activity.totals.tokens, locale)}</b>
          <small>{t("Verbrauchte Tokens", "Tokens used")}</small>
        </div>
      </div>
      <ResponsiveTable
        label={t("Läufe", "Runs")}
        rows={activity.runs}
        rowKey={(r) => r.id}
        empty={<p className="agent-muted">{t("Noch keine Läufe.", "No runs yet.")}</p>}
        columns={[
          {
            key: "when",
            header: t("Wann", "When"),
            primary: true,
            render: (r) => (
              <button type="button" className="text-button agent-run-link" onClick={() => setRunId(r.id)}>
                {when(r.startedAt)}
              </button>
            ),
          },
          { key: "who", header: t("Gestartet von", "Started by"), render: (r) => `${r.person ?? t("Unbekannt", "Unknown")} · ${triggerText(r.trigger, t)}` },
          { key: "request", header: t("Anfrage", "Request"), hideOnPhone: true, render: (r) => <span className="agent-run-request">{r.request}</span> },
          { key: "tools", header: t("Werkzeuge", "Tools"), align: "end", render: (r) => r.tools },
          { key: "tokens", header: t("Tokens", "Tokens"), align: "end", hideOnPhone: true, render: (r) => formatTokens(r.tokens, locale) },
          { key: "outcome", header: t("Ergebnis", "Outcome"), render: outcome },
        ]}
      />
      <p className="agent-muted">
        {t("Jeder Lauf behält jeden Werkzeugaufruf mit Eingabe und Ergebnis und steht im Audit-Log als agent.run.", "Each run keeps every tool call with its input and result, and lands in the audit log as agent.run.")}
      </p>
    </div>
  );
}

function RunView({ pageId, runId, pages, onBack, onError }: { pageId: string; runId: string; pages: PageRef[]; onBack: () => void; onError: (e: unknown) => void }) {
  const t = useT();
  const locale = useLocale();
  const [run, setRun] = useState<RunDetail | null>(null);
  useEffect(() => {
    void api<RunDetail>(`/api/agents/${pageId}/runs/${runId}`).then(setRun, onError);
  }, [pageId, runId, onError]);
  return (
    <div className="agent-run" aria-label={t("Lauf", "Run")}>
      <button type="button" className="button compact" onClick={onBack}>
        <ArrowLeft size={15} aria-hidden /> {t("Alle Läufe", "All runs")}
      </button>
      {!run ? (
        <p className="agent-muted">{t("Lädt …", "Loading …")}</p>
      ) : (
        <>
          <h2 className="agent-run-title">{new Date(run.startedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}</h2>
          <p className="agent-muted">
            {run.person ?? t("Unbekannt", "Unknown")} · {triggerText(run.trigger, t)} · {run.model} · {t(`Version ${run.version}`, `Version ${run.version}`)} · {outcomeText(run.status, t)} ·{" "}
            {t(`${formatTokens(run.tokensIn + run.tokensOut, locale)} Tokens`, `${formatTokens(run.tokensIn + run.tokensOut, locale)} tokens`)}
          </p>
          {run.error && <p className="agent-error">{localizedMessage(run.error, locale)}</p>}
          {run.request && (
            <div className="agent-run-block">
              <h3>{t("Anfrage", "Request")}</h3>
              <p>{run.request}</p>
            </div>
          )}
          <div className="agent-run-block">
            <h3>{t("Werkzeugaufrufe", "Tool calls")}</h3>
            {run.steps.length ? (
              <ol className="agent-run-steps">
                {run.steps.map((s) => (
                  <li key={s.n}>
                    <div className="agent-run-step-head">
                      <code>{s.tool}</code>
                      <span className="agent-muted">
                        {describeInput(s.input, pages)} · {s.outcome} · {s.ms} ms
                      </span>
                    </div>
                    <details>
                      <summary>{t("Eingabe und Ergebnis", "Input and result")}</summary>
                      <pre>{JSON.stringify(s.input, null, 2)}</pre>
                      {s.hidden ? (
                        <p className="agent-muted agent-hidden-result">
                          <EyeSlash size={14} aria-hidden /> {t("Ergebnis ausgeblendet: Es stammt von einer Seite oder einem Eintrag, den du nicht lesen darfst.", "Result hidden: it came from a page or record you may not read.")}
                        </p>
                      ) : (
                        <pre>{(s.result ?? "").slice(0, 20_000)}</pre>
                      )}
                    </details>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="agent-muted">{t("Keine Werkzeugaufrufe.", "No tool calls.")}</p>
            )}
          </div>
          {run.suggestions.length > 0 && (
            <div className="agent-run-block">
              <h3>{t("Vorschläge", "Suggestions")}</h3>
              <ul className="agent-run-suggestions">
                {run.suggestions.map((s) => (
                  <li key={s.id}>
                    {s.summary} · <span className="agent-muted">{s.state === "open" ? t("wartet", "waiting") : s.state === "applied" ? t("angewendet", "applied") : s.state === "discarded" ? t("verworfen", "discarded") : t("fehlgeschlagen", "failed")}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {run.answer && (
            <div className="agent-run-block">
              <h3>{t("Antwort", "Answer")}</h3>
              <pre className="agent-run-answer">{run.answer}</pre>
            </div>
          )}
        </>
      )}
    </div>
  );
}
