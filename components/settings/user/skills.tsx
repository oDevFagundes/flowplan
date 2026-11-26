"use client";
// Settings → Skills (lib/skills.ts): instructions for AI assistants that
// reach the people of the chosen workspaces as MCP prompts – in Claude Code
// the slash command /mcp__flowplan__<name>. The list is #settings/skills,
// one skill's page #settings/skills/<id> and a new one #settings/skills/new.
// Owners write and change skills; members see the ones they may use.
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { ArrowCounterClockwise, ArrowLeft, Copy, MagicWand, PencilSimple, Plus, Trash, X } from "@phosphor-icons/react";
import { useT } from "../../i18n";
import { api } from "../../ui";
import { Select } from "../../select";
import { CONTROL, DangerZone, EmptyState, SettingGroup, SettingRow, StatusBadge, SwitchRow } from "../../settings-ui";
import { useSettingsRoute } from "../shell";
import { useUserSettings } from "../user-context";
import { GroupPicker, groupLabel } from "../admin/group-picker";
import { settingsHash } from "@/lib/settings-sections";
import { useFeatureModules } from "@/lib/feature-modules-client";
import { LOCALE_TAG } from "@/lib/locale-tag";
import { fillSkill, missingArguments, slashCommand, SKILL_ARGUMENT, SKILL_ARGUMENTS_MAX, SKILL_BODY_MAX, SKILL_DESCRIPTION_MAX, SKILL_NAME, type SkillArgument } from "@/lib/skill-render";
import type { GroupChoice } from "@/lib/group-keys";

type Skill = {
  id: string;
  name: string;
  title: string;
  description: string;
  body: string;
  arguments: SkillArgument[];
  status: "draft" | "active";
  version: number;
  workspaces: string[];
  access: string[];
  uses: number;
  last_used_at: number | null;
  updated_at: number;
  manage: boolean;
  // source "token": saved by an AI or API client – always a draft.
  versions: { number: number; saved_at: number; saved_by: string | null; source: "browser" | "token" }[];
};
type Data = {
  owner: boolean;
  skills: Skill[];
  workspaces: { id: string; name: string }[];
  people: { id: string; name: string; email: string }[];
  groups: GroupChoice[];
  // The names of every workspace a listed skill is offered in.
  workspaceNames: Record<string, string>;
};
type Draft = Pick<Skill, "name" | "title" | "description" | "body" | "arguments" | "status" | "workspaces" | "access">;

const skillHash = (anchor?: string) => settingsHash({ area: "settings", section: "skills", anchor });
const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString(LOCALE_TAG, { dateStyle: "short", timeStyle: "short" }) : "–");
const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {});
const EXAMPLE = `Review the change described below.

1. Summarize what it does in two sentences.
2. List risks and missing tests.
3. End with a clear recommendation.

Change: {{change}}`;

export default function SkillsSection() {
  const t = useT();
  const { boot, onError } = useUserSettings();
  const route = useSettingsRoute("settings");
  const view = route.section === "skills" ? route.anchor : null;
  const off = useFeatureModules().off?.includes("skills");
  const [data, setData] = useState<Data | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<Data>(`/api/skills?workspace=${boot.workspace.id}`));
    } catch (e) {
      onError((e as Error).message);
    }
  }, [boot.workspace.id, onError]);
  useEffect(() => {
    if (!off && !boot.user.demo) void load();
  }, [load, off, boot.user.demo]);

  if (boot.user.demo || off)
    return (
      <EmptyState icon={<MagicWand size={20} />} title={off ? t("Skills sind auf dieser Instanz ausgeschaltet", "Skills are switched off on this instance") : t("In der Demo nicht verfügbar.", "Not available in the demo.")} />
    );
  if (!data)
    return (
      <p className="setting-note settings-loading" role="status">
        {t("Wird geladen …", "Loading …")}
      </p>
    );
  if (view) {
    const skill = view === "new" ? null : data.skills.find((s) => s.id === view);
    if (view !== "new" && !skill)
      return (
        <EmptyState icon={<MagicWand size={20} />} title={t("Skill nicht gefunden", "Skill not found")} action={<a className="button" href={skillHash()}>{t("Alle Skills", "All skills")}</a>} />
      );
    if (!skill && !data.owner) return <EmptyState icon={<MagicWand size={20} />} title={t("Nur für Eigentümer des Arbeitsbereichs", "Only for owners of the workspace")} />;
    return skill && !skill.manage ? (
      <SkillView skill={skill} />
    ) : (
      <SkillEditor
        key={skill?.id ?? "new"}
        skill={skill ?? null}
        data={data}
        workspaceId={boot.workspace.id}
        onDone={async (next) => {
          await load();
          location.hash = skillHash(next);
        }}
      />
    );
  }
  return <SkillList data={data} />;
}

function Access({ skill }: { skill: Pick<Skill, "access"> }) {
  const t = useT();
  if (!skill.access.length) return <>{t("Alle im Arbeitsbereich", "Everyone in the workspace")}</>;
  const people = skill.access.filter((p) => p.startsWith("user:")).length,
    groups = skill.access.length - people;
  return <>{[people ? t(`${people} Personen`, `${people} people`) : "", groups ? t(`${groups} Gruppen`, `${groups} groups`) : ""].filter(Boolean).join(" · ")}</>;
}

function SkillList({ data }: { data: Data }) {
  const t = useT();
  const create = data.owner ? (
    <a className="button primary" href={skillHash("new")}>
      <Plus size={16} aria-hidden /> {t("Skill anlegen", "Create skill")}
    </a>
  ) : undefined;
  return (
    <SettingGroup
      id="list"
      title={t("Skills des Arbeitsbereichs", "Skills of the workspace")}
      description={t(
        "Anweisungen für KI-Assistenten. Aktive Skills erscheinen über MCP als Slash-Befehle, in Claude Code als /mcp__flowplan__<name>. Nach Änderungen die MCP-Verbindung neu verbinden (/mcp).",
        "Instructions for AI assistants. Active skills appear over MCP as slash commands, in Claude Code as /mcp__flowplan__<name>. After changes, reconnect the MCP connection (/mcp).",
      )}
      actions={data.skills.length ? create : undefined}
    >
      {!data.skills.length ? (
        <div className="setting-row wide">
          <EmptyState icon={<MagicWand size={20} />} title={t("Noch keine Skills", "No skills yet")} action={create}>
            {data.owner
              ? t("Zum Beispiel eine Anleitung für Code-Reviews, Protokolle oder Anforderungen.", "For example a guide for code reviews, minutes or requirements.")
              : t("Eigentümer des Arbeitsbereichs legen Skills an.", "Owners of the workspace create skills.")}
          </EmptyState>
        </div>
      ) : (
        <ul className="webhook-list">
          {data.skills.map((s) => (
            <li key={s.id} className="webhook-item">
              <div className="webhook-item-main">
                <a className="webhook-url" href={skillHash(s.id)}>
                  {s.title || s.name}
                </a>
                <span className="webhook-meta">
                  <StatusBadge tone={s.status === "active" ? "ok" : "off"}>{s.status === "active" ? t("Aktiv", "Active") : t("Entwurf", "Draft")}</StatusBadge>
                  <code>{slashCommand(s.name)}</code>
                </span>
                {s.description && <small>{s.description}</small>}
                <small>
                  {data.owner && (
                    <>
                      <Access skill={s} />
                      {" · "}
                    </>
                  )}
                  {t(`Version ${s.version} · ${s.uses}× abgerufen · zuletzt ${when(s.last_used_at)}`, `Version ${s.version} · fetched ${s.uses}× · last ${when(s.last_used_at)}`)}
                </small>
              </div>
              <div className="webhook-actions">
                <button type="button" className="button" onClick={() => copy(slashCommand(s.name))}>
                  <Copy size={15} aria-hidden /> {t("Befehl kopieren", "Copy command")}
                </button>
                <a className="button" href={skillHash(s.id)} aria-label={s.manage ? t(`Skill ${s.name} bearbeiten`, `Edit skill ${s.name}`) : t(`Skill ${s.name} ansehen`, `View skill ${s.name}`)}>
                  <PencilSimple size={15} aria-hidden /> {s.manage ? t("Bearbeiten", "Edit") : t("Ansehen", "View")}
                </a>
              </div>
            </li>
          ))}
        </ul>
      )}
    </SettingGroup>
  );
}

// A skill someone may use but not change.
function SkillView({ skill }: { skill: Skill }) {
  const t = useT();
  return (
    <div className="webhook-editor">
      <div className="webhook-editor-head">
        <a className="button" href={skillHash()}>
          <ArrowLeft size={16} aria-hidden /> {t("Alle Skills", "All skills")}
        </a>
        <h2>{skill.title || skill.name}</h2>
      </div>
      <SettingGroup id="skill" title={t("Skill", "Skill")} description={skill.description}>
        <SettingRow label={t("Slash-Befehl", "Slash command")} description={t("In Claude Code; andere Programme zeigen MCP-Prompts unter eigenem Namen.", "In Claude Code; other apps show MCP prompts under their own names.")}>
          <code>{slashCommand(skill.name)}</code>
          <button type="button" className="button" onClick={() => copy(slashCommand(skill.name))}>
            <Copy size={14} aria-hidden /> {t("Kopieren", "Copy")}
          </button>
        </SettingRow>
        {!!skill.arguments.length && (
          <SettingRow label={t("Argumente", "Arguments")} wide>
            <ul className="skill-arguments-view">
              {skill.arguments.map((a) => (
                <li key={a.name}>
                  <code>{a.name}</code>
                  {a.required ? ` (${t("Pflicht", "required")})` : ""}
                  {a.description ? ` – ${a.description}` : ""}
                </li>
              ))}
            </ul>
          </SettingRow>
        )}
        <div className="setting-row wide">
          <pre className="mcp-config skill-body-view">{skill.body}</pre>
        </div>
      </SettingGroup>
    </div>
  );
}

const draftOf = (s: Skill | null, workspaceId: string): Draft =>
  s
    ? { name: s.name, title: s.title, description: s.description, body: s.body, arguments: s.arguments, status: s.status, workspaces: s.workspaces, access: s.access }
    : { name: "", title: "", description: "", body: EXAMPLE, arguments: [{ name: "change", description: "What to review", required: true }], status: "draft", workspaces: [workspaceId], access: [] };

function SkillEditor({ skill, data, workspaceId, onDone }: { skill: Skill | null; data: Data; workspaceId: string; onDone: (anchor?: string) => Promise<void> }) {
  const t = useT();
  const ids = { name: useId(), title: useId(), description: useId(), body: useId(), person: useId() };
  const [draft, setDraft] = useState<Draft>(() => draftOf(skill, workspaceId)),
    [specific, setSpecific] = useState(!!skill?.access.length),
    [sample, setSample] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setArg = (i: number, patch: Partial<SkillArgument>) => set("arguments", draft.arguments.map((a, j) => (j === i ? { ...a, ...patch } : a)));

  // Workspaces to choose: the owner's, and ones the skill is already in.
  const workspaceChoices = useMemo(() => {
    const list = [...data.workspaces];
    for (const w of draft.workspaces) if (!list.some((x) => x.id === w)) list.push({ id: w, name: data.workspaceNames[w] ?? "–" });
    return list;
  }, [data.workspaces, data.workspaceNames, draft.workspaces]);
  const personName = (p: string) => {
    const person = data.people.find((x) => `user:${x.id}` === p);
    return person ? `${person.name} <${person.email}>` : t("Unbekannte Person", "Unknown person");
  };
  const groupName = (p: string) => {
    const group = data.groups.find((g) => g.id === p);
    return group ? groupLabel(group, t) : p.startsWith("dir:") ? `${t("Verzeichnis", "Directory")} · ${p.slice(4)}` : t("Unbekannte Gruppe", "Unknown group");
  };
  const access = specific ? draft.access : [];
  const taken = new Set(access);
  const addAccess = (p: string) => !taken.has(p) && set("access", [...draft.access, p]);

  const nameOk = SKILL_NAME.test(draft.name);
  const argsOk = draft.arguments.every((a) => SKILL_ARGUMENT.test(a.name)) && new Set(draft.arguments.map((a) => a.name)).size === draft.arguments.length;
  const missing = missingArguments(draft.arguments, sample);
  const preview = fillSkill(draft.body, draft.arguments, sample);

  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ id: string }>("/api/command", {
        action: "skill.save",
        ...(skill ? { id: skill.id } : {}),
        name: draft.name,
        title: draft.title,
        description: draft.description,
        body: draft.body,
        arguments: draft.arguments,
        status: draft.status,
        workspaceIds: draft.workspaces,
        access,
      });
      await onDone(skill ? skill.id : r.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const restore = async (version: number) => {
    if (!skill || !confirm(t(`Version ${version} wiederherstellen? Sie wird als neue Version gespeichert.`, `Restore version ${version}? It is saved as a new version.`))) return;
    try {
      await api("/api/command", { action: "skill.restore", id: skill.id, version });
      await onDone(skill.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const remove = async () => {
    if (!skill || !confirm(t("Skill löschen? KI-Assistenten bekommen ihn nicht mehr; seine Versionen werden mitgelöscht.", "Delete the skill? AI assistants no longer get it; its versions are deleted too."))) return;
    try {
      await api("/api/command", { action: "skill.delete", id: skill.id });
      await onDone();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="webhook-editor" id={skill ? skill.id : "new"}>
      <div className="webhook-editor-head">
        <a className="button" href={skillHash()}>
          <ArrowLeft size={16} aria-hidden /> {t("Alle Skills", "All skills")}
        </a>
        <h2>{skill ? skill.title || skill.name : t("Neuer Skill", "New skill")}</h2>
      </div>
      <form
        method="post"
        action="/api/auth/no-script"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <SettingGroup id="skill" title={t("Skill", "Skill")} description={t("Name und Beschreibung sieht der KI-Assistent; die Beschreibung sagt ihm, wann der Skill passt.", "The AI assistant sees the name and the description; the description tells it when the skill fits.")}>
          <SettingRow id={ids.name} label={t("Name", "Name")} description={nameOk || !draft.name ? <>{t("Slash-Befehl:", "Slash command:")} <code>{slashCommand(draft.name || "…")}</code></> : t("Kleinbuchstaben, Ziffern und Bindestriche, höchstens 64 Zeichen.", "Lowercase letters, digits and hyphens, at most 64 characters.")}>
            <input id={ids.name} className={CONTROL.md} required maxLength={64} pattern={SKILL_NAME.source} value={draft.name} placeholder="review-change" onChange={(e) => set("name", e.target.value.toLowerCase().replace(/[\s_]+/g, "-"))} />
          </SettingRow>
          <SettingRow id={ids.title} label={t("Titel", "Title")}>
            <input id={ids.title} className={CONTROL.lg} maxLength={120} value={draft.title} placeholder={t("Änderung prüfen", "Review a change")} onChange={(e) => set("title", e.target.value)} />
          </SettingRow>
          <SettingRow id={ids.description} label={t("Beschreibung", "Description")} wide>
            <textarea id={ids.description} rows={2} maxLength={SKILL_DESCRIPTION_MAX} value={draft.description} placeholder={t("Wann der Skill passt, in einem Satz.", "When the skill fits, in one sentence.")} onChange={(e) => set("description", e.target.value)} />
          </SettingRow>
          {skill && skill.status === "draft" && skill.versions[0]?.source === "token" && (
            <p className="setting-note skill-review-note" role="status">
              {t("Diese Version hat ein KI-Assistent oder API-Client geschrieben. Prüfe sie, bevor du sie aktivierst.", "An AI assistant or API client wrote this version. Check it before activating.")}
            </p>
          )}
          <SwitchRow
            label={t("Aktiv", "Active")}
            description={t("Nur aktive Skills erreichen KI-Assistenten. Entwürfe sehen nur Eigentümer.", "Only active skills reach AI assistants. Owners alone see drafts.")}
            checked={draft.status === "active"}
            onChange={(on) => set("status", on ? "active" : "draft")}
          />
        </SettingGroup>

        <SettingGroup
          id="arguments"
          title={t("Argumente", "Arguments")}
          description={<>{t("Werte, die man beim Aufruf mitgibt. Im Text steht", "Values given when calling it. In the text,")} <code>{"{{name}}"}</code> {t("für ein Argument und", "stands for one argument and")} <code>$ARGUMENTS</code> {t("für alle.", "for all of them.")}</>}
          actions={
            draft.arguments.length < SKILL_ARGUMENTS_MAX ? (
              <button type="button" className="button" onClick={() => set("arguments", [...draft.arguments, { name: "", description: "", required: false }])}>
                <Plus size={15} aria-hidden /> {t("Argument", "Argument")}
              </button>
            ) : undefined
          }
        >
          {draft.arguments.map((a, i) => (
            <div key={i} className="setting-row wide skill-argument">
              <input aria-label={t("Name des Arguments", "Argument name")} className={CONTROL.sm} required maxLength={32} pattern={SKILL_ARGUMENT.source} value={a.name} placeholder="topic" onChange={(e) => setArg(i, { name: e.target.value.toLowerCase() })} />
              <input aria-label={t("Beschreibung des Arguments", "Argument description")} maxLength={200} value={a.description} placeholder={t("Beschreibung", "Description")} onChange={(e) => setArg(i, { description: e.target.value })} />
              <label className="skill-required">
                <input type="checkbox" checked={a.required} onChange={(e) => setArg(i, { required: e.target.checked })} /> {t("Pflicht", "Required")}
              </label>
              <button type="button" className="button compact" aria-label={t(`Argument ${a.name} entfernen`, `Remove argument ${a.name}`)} onClick={() => set("arguments", draft.arguments.filter((_, j) => j !== i))}>
                <X size={14} aria-hidden />
              </button>
            </div>
          ))}
          {!argsOk && <p className="setting-note" role="alert">{t("Argumente: Kleinbuchstaben, Ziffern und _, mit einem Buchstaben vorn, jeder Name einmal.", "Arguments: lowercase letters, digits and _, starting with a letter, each name once.")}</p>}
        </SettingGroup>

        <SettingGroup id="instructions" title={t("Anweisungen", "Instructions")} description={t("Markdown. Der KI-Assistent bekommt diesen Text als Nachricht der Person, die den Skill aufruft.", "Markdown. The AI assistant gets this text as a message from the person who calls the skill.")}>
          <div className="setting-row wide">
            <textarea id={ids.body} className="skill-body" aria-label={t("Anweisungen", "Instructions")} required rows={16} maxLength={SKILL_BODY_MAX} value={draft.body} onChange={(e) => set("body", e.target.value)} />
          </div>
        </SettingGroup>

        <SettingGroup id="access" title={t("Verfügbarkeit", "Availability")} description={t("In welchen Arbeitsbereichen der Skill angeboten wird und wer ihn nutzen darf. Ändern dürfen ihn danach nur Eigentümer aller gewählten Arbeitsbereiche.", "Which workspaces offer the skill and who may use it. Afterwards only owners of all chosen workspaces may change it.")}>
          <SettingRow label={t("Arbeitsbereiche", "Workspaces")} wide>
            <div className="skill-checks">
              {workspaceChoices.map((w) => (
                <label key={w.id}>
                  <input
                    type="checkbox"
                    checked={draft.workspaces.includes(w.id)}
                    disabled={!data.workspaces.some((x) => x.id === w.id)}
                    onChange={(e) => set("workspaces", e.target.checked ? [...draft.workspaces, w.id] : draft.workspaces.filter((x) => x !== w.id))}
                  />{" "}
                  {w.name}
                </label>
              ))}
            </div>
          </SettingRow>
          <SwitchRow
            label={t("Nur bestimmte Personen und Gruppen", "Only certain people and groups")}
            description={t("Aus: alle Mitglieder der gewählten Arbeitsbereiche (ohne Gäste).", "Off: every member of the chosen workspaces (no guests).")}
            checked={specific}
            onChange={setSpecific}
          />
          {specific && (
            <>
              <SettingRow id={ids.person} label={t("Person hinzufügen", "Add person")}>
                <Select id={ids.person} className={CONTROL.lg} value="" onChange={(e) => e.target.value && addAccess(e.target.value)}>
                  <option value="">{t("Auswählen …", "Choose …")}</option>
                  {data.people
                    .filter((p) => !taken.has(`user:${p.id}`))
                    .map((p) => (
                      <option key={p.id} value={`user:${p.id}`}>
                        {p.name} &lt;{p.email}&gt;
                      </option>
                    ))}
                </Select>
              </SettingRow>
              <GroupPicker label={t("Gruppe hinzufügen", "Add group")} description={t("Gruppen der Arbeitsbereiche oder Verzeichnisgruppen, etwa aus Keycloak.", "Workspace groups or directory groups, for example from Keycloak.")} groups={data.groups} taken={taken} onPick={addAccess} />
              <div className="setting-row wide">
                {!access.length ? (
                  <p className="setting-note">{t("Noch niemand gewählt. Füge jemanden hinzu oder schalte den Schalter aus, um zu speichern.", "Nobody chosen yet. Add someone, or turn the switch off to save.")}</p>
                ) : (
                  <ul className="skill-access">
                    {access.map((p) => (
                      <li key={p}>
                        <span>{p.startsWith("user:") ? personName(p) : groupName(p)}</span>
                        <button type="button" className="button compact" aria-label={t("Entfernen", "Remove")} onClick={() => set("access", draft.access.filter((x) => x !== p))}>
                          <X size={14} aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </SettingGroup>

        <SettingGroup id="test" title={t("Testen", "Test")} description={t("So kommt der Text beim KI-Assistenten an.", "This is the text the AI assistant receives.")}>
          {draft.arguments
            .filter((a) => SKILL_ARGUMENT.test(a.name))
            .map((a) => (
              <SettingRow key={a.name} id={`skill-sample-${a.name}`} label={a.name} description={a.description}>
                <input id={`skill-sample-${a.name}`} className={CONTROL.lg} value={sample[a.name] ?? ""} onChange={(e) => setSample((s) => ({ ...s, [a.name]: e.target.value }))} />
              </SettingRow>
            ))}
          <div className="setting-row wide" aria-live="polite">
            {missing.length ? <p className="setting-note">{t(`Es fehlt: ${missing.join(", ")}`, `Missing: ${missing.join(", ")}`)}</p> : <pre className="mcp-config skill-body-view">{preview}</pre>}
          </div>
        </SettingGroup>

        {skill && !!skill.versions.length && (
          <SettingGroup id="versions" title={t("Versionen", "Versions")}>
            {skill.versions.map((v) => (
              <SettingRow key={v.number} label={t(`Version ${v.number}`, `Version ${v.number}`)} description={`${when(v.saved_at)}${v.saved_by ? ` · ${v.saved_by}` : ""}${v.source === "token" ? ` · ${t("über API-Token", "via API token")}` : ""}`}>
                {v.number === skill.version ? (
                  <StatusBadge tone="info">{t("Aktuell", "Current")}</StatusBadge>
                ) : (
                  <button type="button" className="button" onClick={() => void restore(v.number)}>
                    <ArrowCounterClockwise size={14} aria-hidden /> {t("Wiederherstellen", "Restore")}
                  </button>
                )}
              </SettingRow>
            ))}
          </SettingGroup>
        )}

        <div className="webhook-editor-actions">
          {error && (
            <span role="alert" className="save-state error">
              {error}
            </span>
          )}
          <a className="button" href={skillHash()}>
            {t("Abbrechen", "Cancel")}
          </a>
          <button className="button primary" disabled={busy || !nameOk || !argsOk || !draft.workspaces.length || !draft.body.trim() || (specific && !access.length)}>
            {skill ? t("Änderungen speichern", "Save changes") : t("Skill anlegen", "Create skill")}
          </button>
        </div>
      </form>

      {skill && (
        <DangerZone id="delete">
          <SettingRow label={t("Skill löschen", "Delete skill")} description={t("KI-Assistenten bekommen ihn nicht mehr; seine Versionen werden mitgelöscht.", "AI assistants no longer get it; its versions are deleted too.")}>
            <button type="button" className="button danger" onClick={() => void remove()}>
              <Trash size={14} aria-hidden /> {t("Skill löschen …", "Delete skill …")}
            </button>
          </SettingRow>
        </DangerZone>
      )}
    </div>
  );
}
