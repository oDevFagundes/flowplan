"use client";
// The Setup tab of an agent page (openspec add-agents tasks 6.1, 6.2;
// agent-pages): Identity, Instructions, Context, Model, Tools, Where it
// works, Who can use it, then Save and Test in chat, and the versions with
// view and restore. People who may not edit the agent see it read only.
import { useEffect, useMemo, useState } from "react";
import { ArrowCounterClockwise, Info, Plug, Warning, X } from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api } from "../ui";
import { Select } from "../select";
import { GroupOptions } from "../settings/admin/group-picker";
import { localizedMessage } from "@/lib/i18n-errors";
import { moduleShownIn } from "@/lib/feature-modules";
import { useHiddenModules } from "@/lib/feature-modules-client";
import { HANDLE_TOO_SHORT, handleFrom, handleTooShort } from "@/lib/agents/handle";
import { describeSchedule, SCHEDULE_TASK_MAX, scheduleCron, scheduleParts, weekdayName, type ScheduleKind } from "@/lib/agents/schedule";
import { STEP_LIMITS, type AgentAccess, type AgentContext, type ToolGroup, type ToolMode, type ToolModes } from "@/lib/agents/types";
import type { GroupChoice } from "@/lib/group-keys";
import { GROUPS, groupHint, groupName, modeName, statusText, type AgentPayload, type PageRef, type SpaceRef } from "./model";

type Models = { available: boolean; models: { id: string; provider: string; default?: boolean }[]; defaultModel: string | null; missing: string | null };
type Choices = { people: { id: string; name: string; email: string }[]; groups: GroupChoice[]; selected: { key: string; name: string }[] };
type Version = { version: number; savedBy: string | null; savedVia: "browser" | "token"; savedAt: number; snapshot: Record<string, unknown> };

type Draft = {
  name: string;
  description: string;
  instructions: string;
  context: AgentContext;
  model: string | null;
  stepLimit: number;
  tools: ToolModes;
  chat: boolean;
  mention: boolean;
  workflow: boolean;
  mcp: boolean;
  schedule: ScheduleDraft;
  access: AgentAccess;
};
// The schedule section (spec agent-triggers "Schedule"): a preset or a
// cron expression, the time zone and the task; saved as { cron, tz, task }.
type ScheduleDraft = { on: boolean; kind: ScheduleKind; time: string; weekday: number; cron: string; tz: string; task: string };
const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
const scheduleDraftOf = (a: AgentPayload): ScheduleDraft => {
  const s = a.triggers.schedule;
  if (!s) return { on: false, kind: "weekdays", time: "08:00", weekday: 1, cron: "0 8 * * 1-5", tz: browserZone(), task: "" };
  const p = scheduleParts(s.cron);
  return { on: true, kind: p.kind, time: p.time, weekday: p.weekday, cron: s.cron, tz: s.tz, task: s.task };
};
const draftOf = (a: AgentPayload): Draft => ({
  name: a.name,
  description: a.description,
  instructions: a.instructions,
  context: a.context,
  model: a.model,
  stepLimit: a.stepLimit,
  tools: a.tools,
  chat: a.triggers.chat,
  mention: a.triggers.mention,
  workflow: a.triggers.workflow,
  mcp: !!a.triggers.mcp,
  schedule: scheduleDraftOf(a),
  access: a.access,
});
const SKILL_REF = /(?:^|[\s(])\/([a-z0-9][a-z0-9-]{0,63})(?![\w/-])/g;

export type AgentSetupProps = {
  agent: AgentPayload;
  manage: boolean;
  pages: PageRef[];
  spaces: SpaceRef[];
  onReload: () => void | Promise<void>;
  onError: (error: unknown) => void;
  onTestInChat: () => void;
};

export default function AgentSetup({ agent, manage, pages, spaces, onReload, onError, onTestInChat }: AgentSetupProps) {
  const t = useT();
  const locale = useLocale();
  const hidden = useHiddenModules();
  const pageId = agent.pageId;
  const [draft, setDraft] = useState<Draft>(() => draftOf(agent));
  const [models, setModels] = useState<Models | null>(null);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // A new version from elsewhere (save, restore, activate): the form follows.
  useEffect(() => setDraft(draftOf(agent)), [agent]);
  useEffect(() => {
    void api<Models>(`/api/agents/${pageId}/models`).then(setModels, () => setModels({ available: false, models: [], defaultModel: null, missing: null }));
    if (manage) void api<Choices>(`/api/agents/${pageId}/choices`).then(setChoices, onError);
  }, [pageId, manage, onError, agent.version]);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setSaved(false);
    setDraft((d) => ({ ...d, [key]: value }));
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(agent));
  const skills = useMemo(() => [...new Set([...draft.instructions.matchAll(SKILL_REF)].map((m) => m[1]))], [draft.instructions]);
  const space = spaces.find((s) => s.id === agent.spaceId);
  const ro = !manage;
  // The handle is made from the name (design §15), shown live; the server
  // checks it again (taken, reserved). Unchanged name: the stored handle.
  const renamed = draft.name.trim() !== agent.name;
  const handle = renamed ? handleFrom(draft.name) : agent.handle;
  const tooShort = renamed && handleTooShort(handle);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api("/api/command", {
        action: "agent.update",
        pageId,
        baseVersion: agent.version,
        name: draft.name,
        description: draft.description,
        instructions: draft.instructions,
        context: draft.context,
        model: draft.model,
        stepLimit: draft.stepLimit,
        tools: draft.tools,
        triggers: { chat: draft.chat, mention: draft.mention, workflow: draft.workflow, mcp: draft.mcp, schedule: draft.schedule.on ? { cron: scheduleCron(draft.schedule), tz: draft.schedule.tz, task: draft.schedule.task } : null },
        access: draft.access,
      });
      setSaved(true);
      await onReload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const setSchedule = (patch: Partial<ScheduleDraft>) => set("schedule", { ...draft.schedule, ...patch });
  const setMode = (group: ToolGroup, mode: ToolMode) => set("tools", { ...draft.tools, [group]: mode });
  const otherSpaces = spaces.filter((s) => s.id !== agent.spaceId && !draft.context.spaceIds.includes(s.id));
  const pickable = pages.filter((p) => p.kind !== "agent" && !draft.context.pageIds.includes(p.id));
  const accessName = (key: string) =>
    key.startsWith("user:")
      ? (choices?.people.find((p) => `user:${p.id}` === key)?.name ?? choices?.selected.find((s) => s.key === key)?.name ?? key)
      : (choices?.groups.find((g) => g.id === key)?.name ?? choices?.selected.find((s) => s.key === key)?.name ?? key);
  const taken = new Set(draft.access.keys);
  const modelLabel = (id: string) => {
    const m = models?.models.find((x) => x.id === id);
    return m ? `${m.id} · ${m.provider}` : id;
  };

  return (
    <div className="agent-setup">
      {!manage && (
        <p className="agent-note" role="note">
          {agent.editable ? t("Nur lesbar, solange Agenten ausgeschaltet sind oder die Seite gesperrt ist.", "Read only while agents are switched off or the page is locked.") : t("Nur Bearbeiter dieser Seite ändern das Setup.", "Only editors of this page change the setup.")}
        </p>
      )}
      <Section title={t("Identität", "Identity")} intro={t("Wie man ihn findet und anspricht.", "How people find it and call it.")}>
        <Field id="agent-name" label={t("Name", "Name")}>
          <input id="agent-name" value={draft.name} maxLength={120} disabled={ro} aria-describedby="agent-handle" aria-invalid={tooShort || undefined} onChange={(e) => set("name", e.target.value)} />
        </Field>
        <p id="agent-handle" className="agent-handle-line" aria-live="polite">
          {t("Erwähnen als", "Mention as")} <strong>{handle ? `@${handle}` : "@…"}</strong>
          <span className="agent-hint"> · {t("Aus dem Namen, in Kommentaren, im KI-Panel und über MCP.", "Made from the name, for comments, the Ask panel and MCP.")}</span>
        </p>
        {tooShort && (
          <p className="agent-error" role="alert">
            {localizedMessage(HANDLE_TOO_SHORT, locale)}
          </p>
        )}
        {!tooShort && handle !== agent.handle && agent.status !== "draft" && (
          <p className="agent-warn" role="note">
            <Warning size={15} aria-hidden />
            {t(
              `Nach dem Speichern heißt der Agent @${handle}, und der Name des MCP-Prompts ändert sich zu /mcp__flowplan__${handle}. @${agent.handle} bleibt 90 Tage für diesen Agenten reserviert.`,
              `After saving, the agent is mentioned as @${handle} and the MCP prompt name changes to /mcp__flowplan__${handle}. @${agent.handle} stays reserved for this agent for 90 days.`,
            )}
          </p>
        )}
        <Field id="agent-description" label={t("Beschreibung", "Description")}>
          <input id="agent-description" value={draft.description} maxLength={500} disabled={ro} onChange={(e) => set("description", e.target.value)} />
        </Field>
      </Section>

      <Section title={t("Anweisungen", "Instructions")} intro={t("Was er tut und wie. Markdown. Kann Skills aus Einstellungen → Skills nutzen.", "What it does and how. Markdown. Can use skills from Settings → Skills.")}>
        <Field id="agent-instructions" label={t("Anweisungen", "Instructions")} hint={skills.length ? t(`Genutzte Skills: ${skills.map((s) => `/${s}`).join(", ")}`, `Skills used here: ${skills.map((s) => `/${s}`).join(", ")}`) : undefined}>
          <textarea id="agent-instructions" className="agent-instructions" value={draft.instructions} maxLength={20_000} rows={10} disabled={ro} onChange={(e) => set("instructions", e.target.value)} />
        </Field>
      </Section>

      <Section title={t("Kontext", "Context")} intro={t("Was er lesen darf. Immer begrenzt auf das, was die Person sehen darf, die mit ihm spricht.", "What it can read. Always limited by what the person talking to it may see.")}>
        <div className="agent-choice" role="radiogroup" aria-label={t("Kontext", "Context")}>
          {(
            [
              ["space", t(`Der ganze Bereich · ${space?.name ?? ""}`, `The whole space · ${space?.name ?? ""}`), t("Neue Seiten gehören dazu.", "New pages are included.")],
              ["pages", t("Ausgewählte Seiten", "Selected pages"), t("Nur die Seiten und Datenbanken, die du wählst, mit ihren Unterseiten.", "Only the pages and databases you pick, with their subpages.")],
              ["spaces", t("Dieser Bereich und weitere", "This space and others"), t("Weitere Bereiche dieses Arbeitsbereichs.", "More spaces of this workspace.")],
            ] as const
          ).map(([mode, title, hint]) => (
            <label key={mode} data-active={draft.context.mode === mode ? "true" : undefined}>
              <input type="radio" name={`agent-context-${pageId}`} checked={draft.context.mode === mode} disabled={ro} onChange={() => set("context", { ...draft.context, mode })} />
              <span>
                <b>{title}</b>
                <small>{hint}</small>
              </span>
            </label>
          ))}
        </div>
        {draft.context.mode === "pages" && (
          <Picked
            label={t("Seite hinzufügen", "Add page")}
            items={draft.context.pageIds.map((id) => ({ id, name: pages.find((p) => p.id === id)?.title ?? id }))}
            options={pickable.map((p) => ({ id: p.id, name: p.title }))}
            disabled={ro}
            onAdd={(id) => set("context", { ...draft.context, pageIds: [...draft.context.pageIds, id] })}
            onRemove={(id) => set("context", { ...draft.context, pageIds: draft.context.pageIds.filter((x) => x !== id) })}
          />
        )}
        {draft.context.mode === "spaces" && (
          <Picked
            label={t("Bereich hinzufügen", "Add space")}
            items={draft.context.spaceIds.map((id) => ({ id, name: spaces.find((s) => s.id === id)?.name ?? id }))}
            options={otherSpaces.map((s) => ({ id: s.id, name: s.name }))}
            disabled={ro}
            onAdd={(id) => set("context", { ...draft.context, spaceIds: [...draft.context.spaceIds, id] })}
            onRemove={(id) => set("context", { ...draft.context, spaceIds: draft.context.spaceIds.filter((x) => x !== id) })}
          />
        )}
        <div className="agent-notice">
          <Info size={15} aria-hidden />
          <span>{t("Private Einträge, PIN-Journale und Seiten „Für KI gesperrt“ werden nie gelesen, wie bei KI fragen.", "Private records, PIN journals and pages marked “Locked for AI” are never read, as with Ask AI.")}</span>
        </div>
      </Section>

      <Section title={t("Modell", "Model")} intro={t("Aus den Modellen, die personal-agents anbietet.", "From the models personal-agents offers.")}>
        <div className="agent-row2">
          <Field id="agent-model" label={t("Modell", "Model")}>
            <Select id="agent-model" value={draft.model ?? ""} disabled={ro} onChange={(e) => set("model", e.target.value || null)}>
              <option value="">{models?.defaultModel ? t(`Standard · ${models.defaultModel}`, `Default · ${models.defaultModel}`) : t("Standardmodell", "Default model")}</option>
              {models?.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {modelLabel(m.id)}
                </option>
              ))}
              {draft.model && !models?.models.some((m) => m.id === draft.model) && <option value={draft.model}>{draft.model}</option>}
            </Select>
          </Field>
          <Field id="agent-steps" label={t("Schritte pro Antwort", "Steps per answer")}>
            <Select id="agent-steps" value={String(draft.stepLimit)} disabled={ro} onChange={(e) => set("stepLimit", Number(e.target.value))}>
              {STEP_LIMITS.map((n) => (
                <option key={n} value={n}>
                  {t(`Bis zu ${n} Werkzeugaufrufe`, `Up to ${n} tool calls`)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {models && !models.available && (
          <p className="agent-warn" role="note">
            <Warning size={15} aria-hidden />
            {t("personal-agents ist gerade nicht erreichbar; die Modellliste fehlt.", "personal-agents cannot be reached right now; the model list is missing.")}
          </p>
        )}
        {models?.missing && (
          <p className="agent-warn" role="alert">
            <Warning size={15} aria-hidden />
            {t(
              `Das Modell ${models.missing} wird nicht mehr angeboten. Der Agent antwortet mit dem Standardmodell${models.defaultModel ? ` (${models.defaultModel})` : ""}.`,
              `The model ${models.missing} is no longer offered. The agent answers with the default model${models.defaultModel ? ` (${models.defaultModel})` : ""}.`,
            )}
          </p>
        )}
      </Section>

      <Section title={t("Werkzeuge", "Tools")} intro={t("Was er tun darf. Änderungen erscheinen als Vorschläge, bis eine Person sie anwendet – außer du erlaubst sie.", "What it may do. Changes it is asked to make show as suggestions until a person applies them, unless you allow them.")}>
        <div className="agent-tools">
          {(["read", "change", "run"] as const).map((kind) => {
            const groups = GROUPS.filter((g) => g.kind === kind && moduleShownIn(hidden, g.module));
            return (
              <div key={kind} role="group" aria-label={kind === "read" ? t("Lesen", "Read") : kind === "change" ? t("Ändern", "Change") : t("Ausführen", "Run")}>
                <div className="agent-tool-group">{kind === "read" ? t("Lesen", "Read") : kind === "change" ? t("Ändern", "Change") : t("Ausführen", "Run")}</div>
                {groups.map((g) => (
                  <div key={g.id} className="agent-tool">
                    <div>
                      <div className="agent-tool-name">
                        {groupName(g.id, t)}
                        <code>{g.tools}</code>
                      </div>
                      <div className="agent-tool-desc">{groupHint(g.id, t)}</div>
                    </div>
                    <div className="segmented" role="radiogroup" aria-label={groupName(g.id, t)}>
                      {(g.kind === "read" ? (["off", "allowed"] as const) : (["off", "ask", "allowed"] as const)).map((mode) => (
                        <label key={mode} data-active={draft.tools[g.id] === mode ? "true" : undefined}>
                          <input type="radio" name={`agent-tool-${g.id}-${pageId}`} checked={draft.tools[g.id] === mode} disabled={ro} onChange={() => setMode(g.id, mode)} />
                          {modeName(mode, t)}
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
                {kind === "run" && (
                  <div className="agent-tool soon">
                    <div>
                      <div className="agent-tool-name">
                        <Plug size={15} aria-hidden /> {t("Verbundene Dienste", "Connected services")}
                        <code>MCP</code>
                      </div>
                      <div className="agent-tool-desc">{t("Jira, GitHub … von einer Administratorin hinzugefügt.", "Jira, GitHub … added by an administrator.")}</div>
                    </div>
                    <span className="agent-soon">{t("Kommt später", "Coming later")}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Section>

      <Section title={t("Wo er arbeitet", "Where it works")} intro={t("Wer ihn starten kann und wie.", "Who can start it and how.")}>
        <div className="agent-triggers">
          <div className="agent-trigger">
            <div>
              <b>{t("Chat auf dieser Seite", "Chat on this page")}</b>
              <small>{t("Als die fragende Person, mit ihren Rechten.", "As the person asking, with their rights.")}</small>
            </div>
            <button type="button" role="switch" className="switch" aria-checked={draft.chat} aria-label={t("Chat", "Chat")} disabled={ro} onClick={() => set("chat", !draft.chat)}>
              <span aria-hidden />
            </button>
          </div>
          <div className="agent-trigger">
            <div>
              <b>{t("Nach Zeitplan", "On a schedule")}</b>
              <small>
                {agent.ownerName ? t(`Läuft als ${agent.ownerName}, die Besitzerin oder der Besitzer.`, `Runs as ${agent.ownerName}, its owner.`) : t("Läuft als die Besitzerin oder der Besitzer.", "Runs as the owner.")}{" "}
                {t("Vorschläge warten dann im Tab Aktivität.", "Suggestions then wait in the Activity tab.")}
              </small>
            </div>
            <button type="button" role="switch" className="switch" aria-checked={draft.schedule.on} aria-label={t("Nach Zeitplan", "On a schedule")} disabled={ro} onClick={() => setSchedule({ on: !draft.schedule.on })}>
              <span aria-hidden />
            </button>
          </div>
          {draft.schedule.on && <ScheduleFields schedule={draft.schedule} disabled={ro} onChange={setSchedule} />}
          <div className="agent-trigger">
            <div>
              <b>{t("Erwähnungen in Kommentaren", "Mentions in comments")}</b>
              <small>
                {t(
                  `@${handle} antwortet im Thread, als die erwähnende Person. Liest er etwas, das nicht alle Leser des Threads sehen dürfen, antwortet er nur ihr.`,
                  `@${handle} replies in the thread, as the person who mentioned it. If it reads something not everyone in the thread may see, it answers only that person.`,
                )}
              </small>
            </div>
            <button type="button" role="switch" className="switch" aria-checked={draft.mention} aria-label={t("Erwähnungen in Kommentaren", "Mentions in comments")} disabled={ro} onClick={() => set("mention", !draft.mention)}>
              <span aria-hidden />
            </button>
          </div>
          <div className="agent-trigger">
            <div>
              <b>{t("Als Workflow-Schritt", "As a workflow step")}</b>
              <small>
                {t(
                  "Knoten „Agent fragen“, etwa nach einem Testimport. Läuft als die Person, als die der Workflow läuft; Vorschläge warten im Tab Aktivität, in Testläufen ändert er nichts.",
                  "“Ask agent” node, for example after a test import. Runs as the person the workflow runs as; suggestions wait in the Activity tab, and in test runs it changes nothing.",
                )}
              </small>
            </div>
            <button type="button" role="switch" className="switch" aria-checked={draft.workflow} aria-label={t("Als Workflow-Schritt", "As a workflow step")} disabled={ro} onClick={() => set("workflow", !draft.workflow)}>
              <span aria-hidden />
            </button>
          </div>
          <div className="agent-trigger">
            <div>
              <b>{t("Über MCP", "Over MCP")}</b>
              <small>
                {t(
                  `Claude Code und andere KI-Clients fragen ihn mit ask_agent oder als Prompt /mcp__flowplan__${handle}, als die Person des API-Tokens; mit einem Lese-Token ändert er nichts.`,
                  `Claude Code and other AI clients ask it with ask_agent or as the prompt /mcp__flowplan__${handle}, as the person of the API token; with a read token it changes nothing.`,
                )}
              </small>
            </div>
            <button type="button" role="switch" className="switch" aria-checked={draft.mcp} aria-label={t("Über MCP", "Over MCP")} disabled={ro} onClick={() => set("mcp", !draft.mcp)}>
              <span aria-hidden />
            </button>
          </div>
        </div>
        <Field id="agent-access" label={t("Wer ihn nutzen darf", "Who can use it")}>
          <Select id="agent-access" value={draft.access.mode} disabled={ro} onChange={(e) => set("access", { mode: e.target.value as AgentAccess["mode"], keys: draft.access.keys })}>
            <option value="readers">{t("Alle, die diese Seite lesen dürfen", "Everyone who may read this page")}</option>
            <option value="editors">{t("Nur Bearbeiter dieses Bereichs", "Only editors of this space")}</option>
            <option value="selected">{t("Ausgewählte Personen und Gruppen", "Selected people and groups")}</option>
          </Select>
        </Field>
        {draft.access.mode === "selected" && (
          <div className="agent-access">
            {manage && choices && (
              <div className="agent-row2">
                <Field id="agent-access-person" label={t("Person hinzufügen", "Add person")}>
                  <Select id="agent-access-person" value="" onChange={(e) => e.target.value && set("access", { ...draft.access, keys: [...draft.access.keys, e.target.value] })}>
                    <option value="">{t("Auswählen …", "Choose …")}</option>
                    {choices.people
                      .filter((p) => !taken.has(`user:${p.id}`))
                      .map((p) => (
                        <option key={p.id} value={`user:${p.id}`}>
                          {p.name} &lt;{p.email}&gt;
                        </option>
                      ))}
                  </Select>
                </Field>
                <Field id="agent-access-group" label={t("Gruppe hinzufügen", "Add group")}>
                  <Select id="agent-access-group" value="" onChange={(e) => e.target.value && set("access", { ...draft.access, keys: [...draft.access.keys, e.target.value] })}>
                    <option value="">{t("Auswählen …", "Choose …")}</option>
                    <GroupOptions groups={choices.groups} taken={taken} />
                  </Select>
                </Field>
              </div>
            )}
            {draft.access.keys.length ? (
              <ul className="agent-picked">
                {draft.access.keys.map((key) => (
                  <li key={key}>
                    <span>{accessName(key)}</span>
                    {manage && (
                      <button type="button" className="icon-button" aria-label={t(`${accessName(key)} entfernen`, `Remove ${accessName(key)}`)} onClick={() => set("access", { ...draft.access, keys: draft.access.keys.filter((k) => k !== key) })}>
                        <X size={13} aria-hidden />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="agent-muted">{t("Noch niemand gewählt. Bearbeiter dürfen ihn immer nutzen.", "Nobody chosen yet. Editors may always use it.")}</p>
            )}
          </div>
        )}
      </Section>

      {manage && (
        <div className="agent-save-bar">
          {error ? (
            <span className="agent-error" role="alert">
              {localizedMessage(error, locale)}
            </span>
          ) : (
            <span className="agent-muted" role="status">
              {saved && !dirty ? t("Gespeichert.", "Saved.") : t("Gespeicherte Versionen halten den Verlauf fest.", "Saved versions keep the history.")}
            </span>
          )}
          <button type="button" className="button" onClick={onTestInChat}>
            {t("Im Chat testen", "Test in chat")}
          </button>
          <button type="button" className="button primary" disabled={busy || !dirty || !draft.name.trim() || tooShort} onClick={() => void save()}>
            {t("Speichern", "Save")}
          </button>
        </div>
      )}

      <Versions agent={agent} manage={manage} onReload={onReload} onError={onError} />
    </div>
  );
}

function ScheduleFields({ schedule, disabled, onChange }: { schedule: ScheduleDraft; disabled: boolean; onChange: (patch: Partial<ScheduleDraft>) => void }) {
  const t = useT();
  const locale = useLocale();
  const zones = useMemo(() => {
    let all: string[] = [];
    try {
      all = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    } catch {}
    return [...new Set([schedule.tz, browserZone(), "UTC", ...all])];
  }, [schedule.tz]);
  const cron = scheduleCron(schedule);
  return (
    <div className="agent-schedule">
      <div className="agent-row2">
        <Field id="agent-schedule-kind" label={t("Wiederholen", "Repeat")}>
          <Select
            id="agent-schedule-kind"
            value={schedule.kind}
            disabled={disabled}
            onChange={(e) => {
              const kind = e.target.value as ScheduleKind;
              // Switching to cron starts from the expression of the preset.
              onChange(kind === "cron" ? { kind, cron } : { kind });
            }}
          >
            <option value="daily">{t("Täglich", "Daily")}</option>
            <option value="weekdays">{t("Werktags (Mo–Fr)", "Weekdays (Mon–Fri)")}</option>
            <option value="weekly">{t("Wöchentlich", "Weekly")}</option>
            <option value="cron">{t("Cron-Ausdruck", "Cron expression")}</option>
          </Select>
        </Field>
        {schedule.kind === "cron" ? (
          <Field id="agent-schedule-cron" label={t("Cron-Ausdruck", "Cron expression")} hint={t("Minute Stunde Tag Monat Wochentag, etwa 30 7 * * 1-5", "Minute hour day month weekday, e.g. 30 7 * * 1-5")}>
            <input id="agent-schedule-cron" value={schedule.cron} maxLength={100} disabled={disabled} spellCheck={false} onChange={(e) => onChange({ cron: e.target.value })} />
          </Field>
        ) : (
          <Field id="agent-schedule-time" label={t("Uhrzeit", "Time")}>
            <input id="agent-schedule-time" type="time" value={schedule.time} disabled={disabled} onChange={(e) => onChange({ time: e.target.value || "08:00" })} />
          </Field>
        )}
      </div>
      <div className="agent-row2">
        {schedule.kind === "weekly" && (
          <Field id="agent-schedule-weekday" label={t("Wochentag", "Weekday")}>
            <Select id="agent-schedule-weekday" value={String(schedule.weekday)} disabled={disabled} onChange={(e) => onChange({ weekday: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <option key={d} value={d}>
                  {weekdayName(d, locale)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field id="agent-schedule-tz" label={t("Zeitzone", "Time zone")}>
          <Select id="agent-schedule-tz" value={schedule.tz} disabled={disabled} onChange={(e) => onChange({ tz: e.target.value })}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field id="agent-schedule-task" label={t("Aufgabe", "Task")} hint={describeSchedule({ cron, tz: schedule.tz }, t, locale)}>
        <textarea
          id="agent-schedule-task"
          value={schedule.task}
          rows={3}
          maxLength={SCHEDULE_TASK_MAX}
          disabled={disabled}
          placeholder={t("Fasse den letzten Testlauf in den Release-Notizen zusammen.", "Summarize last night's run in the release notes.")}
          onChange={(e) => onChange({ task: e.target.value })}
        />
      </Field>
    </div>
  );
}

function Section({ title, intro, children }: { title: string; intro: string; children: React.ReactNode }) {
  return (
    <section className="agent-sec">
      <div className="agent-sec-intro">
        <h2>{title}</h2>
        <p>{intro}</p>
      </div>
      <div className="agent-sec-body">{children}</div>
    </section>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="agent-field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <span className="agent-hint">{hint}</span>}
    </div>
  );
}

function Picked({ label, items, options, disabled, onAdd, onRemove }: { label: string; items: { id: string; name: string }[]; options: { id: string; name: string }[]; disabled: boolean; onAdd: (id: string) => void; onRemove: (id: string) => void }) {
  const t = useT();
  return (
    <div className="agent-access">
      {!disabled && (
        <Select aria-label={label} value="" onChange={(e) => e.target.value && onAdd(e.target.value)}>
          <option value="">{label} …</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </Select>
      )}
      {items.length > 0 && (
        <ul className="agent-picked">
          {items.map((i) => (
            <li key={i.id}>
              <span>{i.name}</span>
              {!disabled && (
                <button type="button" className="icon-button" aria-label={t(`${i.name} entfernen`, `Remove ${i.name}`)} onClick={() => onRemove(i.id)}>
                  <X size={13} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// The versions of the setup (task 6.2): each save, who made it and from
// where; view one, and restore it as a new version.
function Versions({ agent, manage, onReload, onError }: { agent: AgentPayload; manage: boolean; onReload: () => void | Promise<void>; onError: (e: unknown) => void }) {
  const t = useT();
  const locale = useLocale();
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<{ versions: Version[] }>(`/api/agents/${agent.pageId}/versions`).then((v) => setVersions(v.versions), onError);
  }, [agent.pageId, agent.version, onError]);
  const restore = async (version: number) => {
    setBusy(true);
    try {
      await api("/api/command", { action: "agent.restoreVersion", pageId: agent.pageId, version });
      setOpen(null);
      await onReload();
    } catch (e) {
      onError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={t("Versionen", "Versions")} intro={t("Jede Speicherung behält das vorige Setup.", "Every save keeps the previous setup.")}>
      {!versions ? (
        <p className="agent-muted">{t("Lädt …", "Loading …")}</p>
      ) : (
        <ul className="agent-versions">
          {versions.map((v) => {
            const snap = v.snapshot as { instructions?: string; status?: "draft" | "active" | "paused"; name?: string; handle?: string; model?: string | null; stepLimit?: number; tools?: Record<string, string> };
            return (
              <li key={v.version}>
                <div className="agent-version-row">
                  <b>{t(`Version ${v.version}`, `Version ${v.version}`)}</b>
                  <span className="agent-muted">
                    {new Date(v.savedAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
                    {v.savedBy ? ` · ${v.savedBy}` : ""}
                    {v.savedVia === "token" ? ` · ${t("über API-Token", "via API token")}` : ""}
                    {snap.status ? ` · ${statusText(snap.status, t)}` : ""}
                  </span>
                  {v.version === agent.version && <span className="agent-version-current">{t("aktuell", "current")}</span>}
                  <button type="button" className="button compact" aria-expanded={open === v.version} onClick={() => setOpen(open === v.version ? null : v.version)}>
                    {open === v.version ? t("Schließen", "Close") : t("Ansehen", "View")}
                  </button>
                  {manage && v.version !== agent.version && (
                    <button type="button" className="button compact" disabled={busy} onClick={() => void restore(v.version)}>
                      <ArrowCounterClockwise size={14} aria-hidden /> {t("Wiederherstellen", "Restore")}
                    </button>
                  )}
                </div>
                {open === v.version && (
                  <div className="agent-version-view">
                    <p className="agent-muted">
                      {snap.name} · @{snap.handle} · {snap.model || t("Standardmodell", "Default model")} · {t(`${snap.stepLimit ?? 10} Schritte`, `${snap.stepLimit ?? 10} steps`)}
                    </p>
                    <pre>{snap.instructions || t("(keine Anweisungen)", "(no instructions)")}</pre>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

