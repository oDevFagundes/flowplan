"use client";
// The view "Testläufe" of a test plan (openspec/changes/add-test-plans,
// lib/test-runs.ts): the plan's runs, one run in Execute mode – a case at a
// time, P/F/B/S record a result as 1–4 rate a card in the study view – and
// its report. Runs and results come from GET /api/test-runs and
// /api/test-run; every change goes through POST /api/command (testrun.*).
// Colours of the results are tokens with a dark variant (app/test-runs.css);
// a colour never stands alone, every result has its word.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Play, CheckCircle, ArrowCounterClockwise, Trash, Copy, ArrowSquareOut } from "@phosphor-icons/react";
import { useT, useLocale } from "./i18n";
import { localeTag } from "@/lib/i18n";
import { Modal, api } from "./ui";
import { testFileUrl } from "@/lib/test-script-links";
import { TEST_PLAN_FIELDS } from "@/lib/database-setup";
import type { Database, Row, User } from "@/lib/types";

type Status = "passed" | "failed" | "blocked" | "skipped";
type Counts = Record<Status | "notrun", number>;
type RunSummary = {
  id: string;
  name: string;
  build: string;
  env: string;
  state: "active" | "completed";
  tester: { id: string; name: string } | null;
  startedAt: number;
  completedAt: number | null;
  counts: Counts;
  cases: number;
  passRate: number | null;
  // manual, ci (imported) or pipeline (started from Flowplan).
  source?: "manual" | "ci" | "pipeline";
  pipeline?: { name?: string; url?: string; state?: string; error?: string; unmatched?: string[] } | null;
};
type SnapshotField = { id: string; name: string; type: string; text: string; links?: { id: string; title: string }[] };
type Case = {
  rowId: string;
  position: number;
  snapshot: { title: string; suite: string; fields: SnapshotField[] };
  status: Status | null;
  actual: string;
  defect: string;
  recordedBy: { id: string; name: string } | null;
  recordedAt: number | null;
  version: number;
  source?: "manual" | "ci";
  attempts?: number;
  flaky?: boolean;
  tests?: string[];
};
type Brief = { rowId: string; title: string };
type Detail = {
  run: RunSummary;
  cases: Case[];
  report: {
    counts: Counts;
    executed: number;
    total: number;
    passRate: number | null;
    problems: { rowId: string; title: string; status: Status; actual: string; defect: string; requirement: { id: string; title: string }[]; link: string }[];
    comparison: { id: string; name: string; fixed: Brief[]; newFailures: Brief[] } | null;
    suites: { name: string; counts: Counts }[];
    flaky?: (Brief & { attempts: number })[];
    unmatched?: string[];
    sources?: { manual: number; ci: number };
  };
};
const ORDER: (Status | "notrun")[] = ["passed", "failed", "blocked", "skipped", "notrun"];
const KEYS: Record<string, Status> = { p: "passed", f: "failed", b: "blocked", s: "skipped" };
const ENVIRONMENTS = ["", "DEV", "TST", "ACC", "PRD"];
// Shown, not stored: the case's fields the run view lays out itself.
const OWN_FIELDS = new Set(["title", TEST_PLAN_FIELDS.suite, TEST_PLAN_FIELDS.lastResult, "pre", "steps", "expected", TEST_PLAN_FIELDS.requirement, TEST_PLAN_FIELDS.link]);

function useStatusNames() {
  const t = useT();
  return {
    passed: t("Bestanden", "Passed"),
    failed: t("Fehlgeschlagen", "Failed"),
    blocked: t("Blockiert", "Blocked"),
    skipped: t("Übersprungen", "Skipped"),
    notrun: t("Nicht ausgeführt", "Not run"),
  } as Record<Status | "notrun", string>;
}

function ResultBar({ counts }: { counts: Counts }) {
  const names = useStatusNames();
  const total = ORDER.reduce((n, k) => n + counts[k], 0) || 1;
  return (
    <div className="testrun-bar" role="img" aria-label={ORDER.map((k) => `${counts[k]} ${names[k]}`).join(", ")}>
      {(["passed", "failed", "blocked", "skipped"] as Status[]).map((k) =>
        counts[k] ? <span key={k} className={`testrun-${k}`} style={{ width: `${(counts[k] / total) * 100}%` }} /> : null,
      )}
    </div>
  );
}
function StatusPill({ status }: { status: Status | null }) {
  const names = useStatusNames();
  return <span className={`testrun-pill testrun-pill-${status || "notrun"}`}>{names[status || "notrun"]}</span>;
}

export type OpenRun = { id: string; mode: "execute" | "report" };
// Cases per suite, in all and as the automation filter counts them.
type SuiteCount = { name: string; count: number; manual?: number; automated?: number };
type Automation = "all" | "manual" | "automated";

export function DatabaseTestRuns({
  pageId,
  database,
  rows,
  members,
  editable,
  onOpenRow,
  onError,
  request,
  onOpenChange,
}: {
  pageId: string;
  database: Database;
  rows: Row[];
  members: Pick<User, "id" | "name">[];
  editable: boolean;
  onOpenRow: (rowId: string) => void;
  onError: (message: string) => void;
  // A run asked for by the address ("&run=<id>", lib/page-location.ts).
  request?: OpenRun | null;
  // The open run (or none), for the address.
  onOpenChange?: (open: OpenRun | null) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [runs, setRuns] = useState<RunSummary[] | null>(null);
  const [open, setOpenState] = useState<OpenRun | null>(request ?? null);
  const setOpen = useCallback(
    (next: OpenRun | null) => {
      setOpenState(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  // A link to another run while this view is shown.
  useEffect(() => {
    if (request) setOpenState(request);
  }, [request]);
  const [starting, setStarting] = useState(false);
  // The suites and their cases, counted by the server (with the runs list).
  const [suites, setSuites] = useState<SuiteCount[] | null>(null);
  // The plan's pipeline (lib/test-pipelines.ts): its name and test file links.
  const [pipeline, setPipeline] = useState<{ name: string; fileUrl: string } | null>(null);
  useEffect(() => {
    api<{ connected: boolean; provider?: string; fileUrl?: string }>(`/api/test-pipeline?page=${pageId}`)
      .then((s) => setPipeline(s.connected ? { name: s.provider === "azure" ? "Azure Pipelines" : "GitHub Actions", fileUrl: s.fileUrl || "" } : null))
      .catch(() => setPipeline(null));
  }, [pageId]);
  const date = (ms: number) => new Date(ms).toLocaleDateString(localeTag(locale), { day: "numeric", month: "short", year: "numeric" });

  const loadRuns = useCallback(async () => {
    try {
      const list = await api<{ runs: RunSummary[]; suites: SuiteCount[] }>(`/api/test-runs?page=${pageId}`);
      setRuns(list.runs);
      setSuites(list.suites);
    } catch (e) {
      onError((e as Error).message);
    }
  }, [pageId, onError]);
  // Records changed elsewhere (another tester, Last result): read again.
  const signal = useMemo(() => rows.map((r) => r.version).join(","), [rows]);
  useEffect(() => {
    void loadRuns();
  }, [loadRuns, signal, database.version]);

  if (open)
    return (
      <TestRun
        pageId={pageId}
        runId={open.id}
        mode={open.mode}
        editable={editable}
        signal={signal}
        date={date}
        onMode={(mode) => setOpen({ ...open, mode })}
        onBack={() => {
          setOpen(null);
          void loadRuns();
        }}
        onOpenRow={onOpenRow}
        onError={onError}
        fileUrl={pipeline?.fileUrl}
      />
    );
  return (
    <div className="testruns">
      <div className="testruns-head">
        <h3>{t("Testläufe", "Runs")}</h3>
        {editable && (
          <button type="button" className="button primary" onClick={() => {
            setStarting(true);
            // Fresh counts: cases may have been added since the list loaded.
            void loadRuns();
          }}>
            <Play size={15} weight="fill" /> {t("Testlauf starten", "Start run")}
          </button>
        )}
      </div>
      {runs === null ? null : runs.length === 0 ? (
        <div className="testruns-empty muted">
          <p>{t("Noch keine Testläufe.", "No runs yet.")}</p>
          <p>
            {t(
              "Ein Testlauf hält für jeden Testfall fest, ob er bestanden hat – für einen Build und eine Umgebung. Der Bericht zeigt danach, was fehlgeschlagen ist und was sich seit dem letzten Lauf geändert hat.",
              "A run records whether each test case passed, for one build and environment. Its report then shows what failed and what changed since the previous run.",
            )}
          </p>
        </div>
      ) : (
        <div className="testruns-table-wrap">
          <table className="testruns-table">
            <thead>
              <tr>
                <th>{t("Testlauf", "Run")}</th>
                <th>{t("Build", "Build")}</th>
                <th>{t("Umgebung", "Environment")}</th>
                <th>{t("Gestartet", "Started")}</th>
                <th>{t("Tester", "Tester")}</th>
                <th>{t("Ergebnisse", "Results")}</th>
                <th>{t("Stand", "State")}</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>
                    <button type="button" className="testruns-open" onClick={() => setOpen({ id: r.id, mode: r.state === "completed" ? "report" : "execute" })}>
                      {r.name}
                    </button>
                    {r.source && r.source !== "manual" && (
                      <span className="testrun-ci" title={r.pipeline?.name || undefined}>
                        {r.source === "pipeline" ? t("Pipeline", "Pipeline") : "CI"}
                      </span>
                    )}
                  </td>
                  <td className="testrun-mono">{r.build}</td>
                  <td>{r.env}</td>
                  <td className="testrun-nowrap">{date(r.startedAt)}</td>
                  <td>{r.tester?.name || ""}</td>
                  <td className="testruns-results">
                    <ResultBar counts={r.counts} />
                    <small className="muted">{t(`${r.counts.passed}/${r.cases} bestanden`, `${r.counts.passed}/${r.cases} passed`)}</small>
                  </td>
                  <td>
                    <span className={`testrun-state testrun-state-${r.state}`}>{r.state === "completed" ? t("Abgeschlossen", "Completed") : t("Läuft", "In progress")}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal open={starting} onClose={() => setStarting(false)} title={t("Testlauf starten", "Start run")}>
        {starting && (
          <StartRun
            pageId={pageId}
            suites={suites}
            pipeline={editable ? pipeline?.name : null}
            members={members}
            onStarted={(id) => {
              setStarting(false);
              setOpen({ id, mode: "execute" });
            }}
          />
        )}
      </Modal>
    </div>
  );
}

function StartRun({
  pageId,
  suites: counted,
  members,
  onStarted,
  pipeline,
}: {
  pageId: string;
  suites: SuiteCount[] | null;
  members: Pick<User, "id" | "name">[];
  onStarted: (runId: string) => void;
  // A connected pipeline (lib/test-pipelines.ts): "Run automated tests".
  pipeline?: string | null;
}) {
  const t = useT();
  const [automation, setAutomation] = useState<Automation>("all");
  // The counts for the chosen filter (older servers send only `count`).
  const suites = useMemo(
    () =>
      (counted || [])
        .filter((s) => s.count > 0 || s.name)
        .map((s) => ({ name: s.name, count: automation === "all" ? s.count : (s[automation] ?? s.count) })),
    [counted, automation],
  );
  const [draft, setDraft] = useState({ name: "", build: "", env: "TST", testerId: "" });
  // Every suite with cases until the person changes the choice (the cases
  // may arrive after the dialog opened).
  const [picked, setChosen] = useState<Set<string> | null>(null);
  const chosen = useMemo(() => picked ?? new Set(suites.filter((s) => s.count).map((s) => s.name)), [picked, suites]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const count = suites.filter((s) => chosen.has(s.name)).reduce((n, s) => n + s.count, 0);
  return (
    <form
      className="testrun-start"
      onSubmit={async (e) => {
        e.preventDefault();
        // "Run automated tests" starts the run and the connected pipeline.
        const trigger = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("data-trigger") === "pipeline";
        setBusy(true);
        setError("");
        try {
          const started = await api<{ id: string }>("/api/command", {
            action: trigger ? "testrun.trigger" : "testrun.start",
            pageId,
            name: draft.name,
            build: draft.build,
            env: draft.env,
            ...(draft.testerId ? { testerId: draft.testerId } : {}),
            suites: [...chosen],
            automation,
          });
          onStarted(started.id);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        {t("Name", "Name")}
        <input required maxLength={120} placeholder={t("z. B. Release 1.6 Regression", "e.g. Release 1.6 regression")} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </label>
      <div className="form-row">
        <label>
          {t("Build oder Version", "Build or version")}
          <input maxLength={80} placeholder="1.6.0-rc1" value={draft.build} onChange={(e) => setDraft({ ...draft, build: e.target.value })} />
        </label>
        <label>
          {t("Umgebung", "Environment")}
          <select value={draft.env} onChange={(e) => setDraft({ ...draft, env: e.target.value })}>
            {ENVIRONMENTS.map((env) => (
              <option key={env} value={env}>
                {env || t("Keine", "None")}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {t("Tester", "Tester")}
        <select value={draft.testerId} onChange={(e) => setDraft({ ...draft, testerId: e.target.value })}>
          <option value="">{t("Ich", "Me")}</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("Testfälle", "Test cases")}
        <select value={automation} onChange={(e) => setAutomation(e.target.value as Automation)}>
          <option value="all">{t("Alle", "All")}</option>
          <option value="manual">{t("Nur manuelle (Manuell, Beides)", "Manual only (Manual, Both)")}</option>
          <option value="automated">{t("Nur automatisierte (Automatisiert, Beides)", "Automated only (Automated, Both)")}</option>
        </select>
      </label>
      <fieldset className="testrun-suites">
        <legend>{t("Suiten", "Suites")}</legend>
        {suites.map((s) => (
          <label key={s.name || "-"} className="testrun-suite">
            <input
              type="checkbox"
              checked={chosen.has(s.name)}
              disabled={!s.count}
              onChange={(e) => {
                const next = new Set(chosen);
                if (e.target.checked) next.add(s.name);
                else next.delete(s.name);
                setChosen(next);
              }}
            />
            <span>{s.name || t("Ohne Suite", "No suite")}</span>
            <small className="muted">{t(`${s.count} Testfälle`, `${s.count} cases`)}</small>
          </label>
        ))}
      </fieldset>
      <p className="muted testrun-hint">
        {t(
          `${count} Testfälle. Der Lauf behält eine Kopie jedes Testfalls, wie er jetzt ist – spätere Änderungen ändern diesen Lauf nicht.`,
          `${count} cases. The run keeps a copy of each test case as it is now – later edits don't change this run.`,
        )}
      </p>
      {error && (
        <p className="testrun-error" role="alert">
          {error}
        </p>
      )}
      <div className="form-actions">
        <button className="button primary" disabled={busy || !count}>
          {t("Testlauf starten", "Start run")}
        </button>
        {pipeline && (
          <button className="button" data-trigger="pipeline" disabled={busy || !count} title={t(`Startet den Lauf und die Pipeline (${pipeline})`, `Starts the run and the pipeline (${pipeline})`)}>
            {t("Automatisierte Tests starten", "Run automated tests")}
          </button>
        )}
      </div>
    </form>
  );
}

function TestRun({
  pageId,
  runId,
  mode,
  editable,
  signal,
  date,
  onMode,
  onBack,
  onOpenRow,
  onError,
  fileUrl,
}: {
  pageId: string;
  runId: string;
  mode: "execute" | "report";
  editable: boolean;
  signal: string;
  date: (ms: number) => string;
  onMode: (mode: "execute" | "report") => void;
  onBack: () => void;
  onOpenRow: (rowId: string) => void;
  onError: (message: string) => void;
  // The connected repository's file address (lib/test-script-links.ts).
  fileUrl?: string;
}) {
  const t = useT();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const load = useCallback(async () => {
    try {
      const next = await api<Detail>(`/api/test-run?page=${pageId}&run=${encodeURIComponent(runId)}`);
      setDetail(next);
      setCurrent((c) => (c && next.cases.some((x) => x.rowId === c) ? c : next.cases.find((x) => !x.status)?.rowId || next.cases[0]?.rowId || null));
    } catch (e) {
      onError((e as Error).message);
    }
  }, [pageId, runId, onError]);
  useEffect(() => {
    void load();
  }, [load, signal]);
  const command = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      return await api<Record<string, unknown>>("/api/command", { pageId, runId, ...body });
    } finally {
      setBusy(false);
    }
  };
  if (!detail) return <div className="testrun" aria-busy="true" />;
  const run = detail.run;
  const active = run.state === "active";
  return (
    <div className="testrun">
      <div className="testrun-head">
        <button type="button" className="button compact" onClick={onBack}>
          <ArrowLeft size={14} /> {t("Alle Testläufe", "All runs")}
        </button>
        <div className="testrun-title">
          <h3>{run.name}</h3>
          <div className="testrun-actions">
            <div className="testrun-switch" role="group" aria-label={t("Ansicht des Testlaufs", "Run view")}>
              <button type="button" aria-pressed={mode === "execute"} onClick={() => onMode("execute")}>
                {t("Ausführen", "Execute")}
              </button>
              <button type="button" aria-pressed={mode === "report"} onClick={() => onMode("report")}>
                {t("Bericht", "Report")}
              </button>
            </div>
            {editable && active && (
              <button
                type="button"
                className="button compact"
                disabled={busy}
                onClick={async () => {
                  try {
                    await command({ action: "testrun.complete" });
                    onMode("report");
                    await load();
                  } catch (e) {
                    onError((e as Error).message);
                  }
                }}
              >
                <CheckCircle size={15} /> {t("Testlauf abschließen", "Complete run")}
              </button>
            )}
            {editable && !active && (
              <button
                type="button"
                className="button compact"
                disabled={busy}
                onClick={async () => {
                  try {
                    await command({ action: "testrun.reopen" });
                    onMode("execute");
                    await load();
                  } catch (e) {
                    onError((e as Error).message);
                  }
                }}
              >
                <ArrowCounterClockwise size={15} /> {t("Wieder öffnen", "Reopen")}
              </button>
            )}
            {editable && (
              <button type="button" className="icon-button" aria-label={t("Testlauf löschen", "Delete run")} disabled={busy} onClick={() => setConfirmDelete(true)}>
                <Trash size={16} />
              </button>
            )}
          </div>
        </div>
        <div className="testrun-meta muted">
          {run.build && (
            <span>
              {t("Build", "Build")} <b className="testrun-mono">{run.build}</b>
            </span>
          )}
          {run.env && (
            <span>
              {t("Umgebung", "Environment")} <b>{run.env}</b>
            </span>
          )}
          {run.tester && (
            <span>
              {t("Tester", "Tester")} <b>{run.tester.name}</b>
            </span>
          )}
          <span>
            {t("Gestartet", "Started")} <b>{date(run.startedAt)}</b>
          </span>
          <span className={`testrun-state testrun-state-${run.state}`}>{active ? t("Läuft", "In progress") : t("Abgeschlossen", "Completed")}</span>
        </div>
        {run.source === "pipeline" && active && run.pipeline && run.pipeline.state !== "received" && (
          <PipelineBanner
            pipeline={run.pipeline}
            editable={editable}
            busy={busy}
            onRetry={async () => {
              try {
                await command({ action: "testrun.trigger" });
                await load();
              } catch (e) {
                onError((e as Error).message);
              }
            }}
          />
        )}
        {confirmDelete && (
          <div className="testrun-confirm" role="alertdialog" aria-label={t("Testlauf löschen", "Delete run")}>
            <span>{t(`„${run.name}“ mit allen Ergebnissen löschen?`, `Delete “${run.name}” with all its results?`)}</span>
            <button type="button" className="button compact" onClick={() => setConfirmDelete(false)}>
              {t("Abbrechen", "Cancel")}
            </button>
            <button
              type="button"
              className="button compact danger"
              disabled={busy}
              onClick={async () => {
                try {
                  await command({ action: "testrun.delete" });
                  onBack();
                } catch (e) {
                  onError((e as Error).message);
                }
              }}
            >
              {t("Löschen", "Delete")}
            </button>
          </div>
        )}
      </div>
      {mode === "execute" ? (
        <Execute
          detail={detail}
          fileUrl={fileUrl}
          current={current}
          editable={editable && active}
          busy={busy}
          onCurrent={setCurrent}
          onOpenRow={onOpenRow}
          onRecord={async (c, status, actual, defect) => {
            await command({ action: "testrun.record", rowId: c.rowId, status, actual, defect, version: c.version });
            await load();
            const after = detail.cases.slice(detail.cases.indexOf(c) + 1).concat(detail.cases).find((x) => !x.status && x.rowId !== c.rowId);
            if (after) setCurrent(after.rowId);
          }}
        />
      ) : (
        <Report detail={detail} onOpenCase={(rowId) => {
          setCurrent(rowId);
          onMode("execute");
        }} />
      )}
    </div>
  );
}

function Execute({
  detail,
  fileUrl,
  current,
  editable,
  busy,
  onCurrent,
  onOpenRow,
  onRecord,
}: {
  detail: Detail;
  fileUrl?: string;
  current: string | null;
  editable: boolean;
  busy: boolean;
  onCurrent: (rowId: string) => void;
  onOpenRow: (rowId: string) => void;
  onRecord: (c: Case, status: Status, actual: string, defect: string) => Promise<void>;
}) {
  const t = useT();
  const names = useStatusNames();
  const c = detail.cases.find((x) => x.rowId === current) || detail.cases[0];
  const [actual, setActual] = useState("");
  const [defect, setDefect] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    setActual(c?.actual || "");
    setDefect(c?.defect || "");
    setError("");
  }, [c?.rowId, c?.version, c?.actual, c?.defect]);
  const record = useCallback(
    async (status: Status) => {
      if (!c || !editable || busy) return;
      if (status === "failed" && !defect.trim()) {
        setError(t("Für ein fehlgeschlagenes Ergebnis brauchst du einen Link zum Fehler.", "A failed result needs a link to the defect."));
        document.getElementById("testrun-defect")?.focus();
        return;
      }
      setError("");
      try {
        await onRecord(c, status, actual, defect.trim());
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [c, editable, busy, defect, actual, onRecord, t],
  );
  // P / F / B / S – not while typing, and not with a modifier (Ctrl+F …).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
      const status = KEYS[e.key.toLowerCase()];
      if (!status) return;
      e.preventDefault();
      void record(status);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [record]);
  if (!c) return <p className="muted">{t("Dieser Testlauf hat keine Testfälle, die du sehen kannst.", "This run has no test cases you can see.")}</p>;
  const field = (id: string) => c.snapshot.fields.find((f) => f.id === id);
  const steps = (field("steps")?.text || "").split("\n").map((s) => s.trim()).filter(Boolean);
  const requirement = field(TEST_PLAN_FIELDS.requirement)?.links || [];
  const link = field(TEST_PLAN_FIELDS.link)?.text || "";
  // The test in the repository, from the Automation ID (lib/test-script-links.ts).
  const script = testFileUrl(fileUrl, field(TEST_PLAN_FIELDS.automationId)?.text || "");
  const others = c.snapshot.fields.filter((f) => !OWN_FIELDS.has(f.id) && f.text);
  const groups: { suite: string; cases: Case[] }[] = [];
  for (const x of detail.cases) {
    const g = groups.find((y) => y.suite === x.snapshot.suite);
    if (g) g.cases.push(x);
    else groups.push({ suite: x.snapshot.suite, cases: [x] });
  }
  const index = detail.cases.indexOf(c);
  return (
    <div className="testrun-exec">
      <nav className="testrun-cases" aria-label={t("Testfälle dieses Laufs", "Cases in this run")}>
        {groups.map((g) => (
          <div key={g.suite || "-"}>
            <div className="testrun-suite-head">{g.suite || t("Ohne Suite", "No suite")}</div>
            {g.cases.map((x) => (
              <button key={x.rowId} type="button" className="testrun-case" aria-current={x.rowId === c.rowId} onClick={() => onCurrent(x.rowId)}>
                <span className={`testrun-dot testrun-dot-${x.status || "notrun"}`} aria-label={names[x.status || "notrun"]} />
                <span className="testrun-case-title">{x.snapshot.title || t("Ohne Titel", "Untitled")}</span>
                {x.flaky && <span className="testrun-flaky">{t("Wackelig", "Flaky")}</span>}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <section className="testrun-case-detail" aria-label={c.snapshot.title}>
        <div className="testrun-case-head">
          <div>
            <small className="muted">
              {t(`${index + 1} von ${detail.cases.length}`, `${index + 1} of ${detail.cases.length}`)} · {c.snapshot.suite || t("Ohne Suite", "No suite")}
            </small>
            <h4>{c.snapshot.title || t("Ohne Titel", "Untitled")}</h4>
          </div>
          <div className="testrun-links">
            {requirement.map((r) => (
              <span key={r.id} className="testrun-chip">
                ↗ {r.title}
              </span>
            ))}
            {link && (
              <a className="testrun-chip" href={link} target="_blank" rel="noopener noreferrer">
                <ArrowSquareOut size={13} /> {link.replace(/^https?:\/\//, "").split("/").pop() || link}
              </a>
            )}
            {script && (
              <a className="testrun-chip" href={script} target="_blank" rel="noopener noreferrer" title={t("Der automatisierte Test im Repository", "The automated test in the repository")}>
                <ArrowSquareOut size={13} /> {t("Test im Repository", "Test in the repository")}
              </a>
            )}
            <button type="button" className="text-button" onClick={() => onOpenRow(c.rowId)}>
              {t("Testfall öffnen", "Open test case")}
            </button>
          </div>
        </div>
        {field("pre")?.text && (
          <div>
            <h5>{field("pre")!.name}</h5>
            <div className="testrun-box">{field("pre")!.text}</div>
          </div>
        )}
        <div>
          <h5>{field("steps")?.name || t("Schritte", "Steps")}</h5>
          <div className="testrun-box">
            {steps.length ? (
              <ol className="testrun-steps">
                {steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ol>
            ) : (
              <span className="muted">—</span>
            )}
          </div>
        </div>
        <div>
          <h5>{field("expected")?.name || t("Erwartetes Ergebnis", "Expected output")}</h5>
          <div className="testrun-box testrun-expected">{field("expected")?.text || "—"}</div>
        </div>
        {others.map((f) => (
          <div key={f.id} className="testrun-other">
            <span className="muted">{f.name}</span> {f.text}
          </div>
        ))}
        <div className="form-row testrun-fill">
          <label>
            {t("Tatsächliches Ergebnis", "Actual output")}
            <textarea
              maxLength={10000}
              disabled={!editable}
              placeholder={t("Was ist passiert? Leer lassen, wenn es passte.", "What happened? Leave empty when it matched.")}
              value={actual}
              onChange={(e) => setActual(e.target.value)}
            />
          </label>
          <label>
            {t("Link zum Fehler", "Defect link")}
            <input id="testrun-defect" type="url" disabled={!editable} placeholder="https://" value={defect} onChange={(e) => setDefect(e.target.value)} />
            <small className="muted">{t("Nötig, wenn das Ergebnis „Fehlgeschlagen“ ist.", "Needed when the result is Failed.")}</small>
          </label>
        </div>
        {error && (
          <p className="testrun-error" role="alert">
            {error}
          </p>
        )}
        {editable && (
          <div className="testrun-verdicts" role="group" aria-label={t("Ergebnis", "Result")}>
            {(["passed", "failed", "blocked", "skipped"] as Status[]).map((s) => (
              <button key={s} type="button" className={`testrun-verdict testrun-verdict-${s}`} aria-pressed={c.status === s} disabled={busy} onClick={() => void record(s)}>
                {names[s]} <kbd>{s[0].toUpperCase()}</kbd>
              </button>
            ))}
          </div>
        )}
        {c.status && c.recordedBy && (
          <small className="muted">
            <StatusPill status={c.status} />{" "}
            {c.source === "ci"
              ? t(`von CI · ${detail.run.pipeline?.name || c.recordedBy.name}`, `by CI · ${detail.run.pipeline?.name || c.recordedBy.name}`)
              : t(`von ${c.recordedBy.name}`, `by ${c.recordedBy.name}`)}
            {c.flaky ? ` · ${t(`wackelig, ${c.attempts} Versuche`, `flaky, ${c.attempts} attempts`)}` : ""}
            {c.recordedAt ? ` · ${new Date(c.recordedAt).toLocaleString()}` : ""}
          </small>
        )}
      </section>
    </div>
  );
}

function Report({ detail, onOpenCase }: { detail: Detail; onOpenCase: (rowId: string) => void }) {
  const t = useT();
  const names = useStatusNames();
  const { report, run } = detail;
  const c = report.counts;
  const [copied, setCopied] = useState<"" | "done" | "select">("");
  const plural = (n: number, one: [string, string], many: [string, string]) => (n === 1 ? t(one[0], one[1]) : t(many[0], many[1]));
  const headline = c.failed
    ? t(`${c.failed} ${plural(c.failed, ["Testfall", "case"], ["Testfälle", "cases"])} fehlgeschlagen`, `${c.failed} ${plural(c.failed, ["Testfall", "case"], ["Testfälle", "cases"])} failed`)
    : c.blocked
      ? t(`Nichts fehlgeschlagen, ${c.blocked} blockiert`, `Nothing failed, ${c.blocked} blocked`)
      : c.notrun
        ? t("Bisher nichts fehlgeschlagen", "Nothing failed so far")
        : t("Alle ausgeführten Testfälle haben bestanden", "Every executed case passed");
  const summary = [
    `${run.name}${run.build ? ` · ${run.build}` : ""}${run.env ? ` · ${run.env}` : ""}${run.tester ? ` · ${run.tester.name}` : ""}`,
    ORDER.map((k) => `${c[k]} ${names[k]}`).join(", ") + ` (${report.executed}/${report.total})`,
    ...report.problems.map((p) => `- ${names[p.status]}: ${p.title}${p.defect ? ` (${p.defect})` : ""}`),
    ...(report.flaky || []).map((f) => `- ${t("Wackelig", "Flaky")}: ${f.title} (${t(`${f.attempts} Versuche`, `${f.attempts} attempts`)})`),
    ...((report.unmatched || []).length ? [`${t("Ohne Testfall", "No test case")}: ${(report.unmatched || []).join(", ")}`] : []),
  ].join("\n");
  return (
    <div className="testrun-report">
      <div className="testrun-summary">
        <div className="testrun-rate">
          {report.passRate === null ? "–" : `${report.passRate} %`}
          <small>{t("Erfolgsquote · ohne Übersprungene und nicht Ausgeführte", "Pass rate · skipped and not run left out")}</small>
        </div>
        <div className="testrun-headline">
          <strong>{headline}</strong>
          <span className="muted">
            {t(`${report.executed} von ${report.total} Testfällen ausgeführt`, `${report.executed} of ${report.total} cases executed`)}
            {run.state === "active" ? t(" (bisher)", " so far") : ""}
          </span>
          <ResultBar counts={c} />
        </div>
        <ul className="testrun-counts">
          {ORDER.map((k) => (
            <li key={k} className={`testrun-count testrun-count-${k}`}>
              <b>{c[k]}</b>
              <span>{names[k]}</span>
            </li>
          ))}
        </ul>
      </div>
      {report.comparison && (
        <div className="testrun-compare">
          <div>
            <h5>{t(`Behoben seit „${report.comparison.name}“`, `Fixed since “${report.comparison.name}”`)}</h5>
            {report.comparison.fixed.length ? report.comparison.fixed.map((x) => <div key={x.rowId}>{x.title}</div>) : <div className="muted">{t("Keine", "None")}</div>}
          </div>
          <div>
            <h5>{t(`Neu fehlgeschlagen seit „${report.comparison.name}“`, `New failures since “${report.comparison.name}”`)}</h5>
            {report.comparison.newFailures.length ? report.comparison.newFailures.map((x) => <div key={x.rowId}>{x.title}</div>) : <div className="muted">{t("Keine", "None")}</div>}
          </div>
        </div>
      )}
      <div>
        <h5>{t("Fehlgeschlagen und blockiert", "Failed and blocked")}</h5>
        {report.problems.length ? (
          <div className="testrun-problems">
            {report.problems.map((p) => (
              <div key={p.rowId} className="testrun-problem">
                <div className="testrun-problem-head">
                  <StatusPill status={p.status} />
                  <b>{p.title}</b>
                  <button type="button" className="button compact" onClick={() => onOpenCase(p.rowId)}>
                    {t("Öffnen", "Open")}
                  </button>
                </div>
                {p.actual && <div className="muted">{p.actual}</div>}
                <div className="testrun-links">
                  {p.requirement.map((r) => (
                    <span key={r.id} className="testrun-chip">
                      ↗ {r.title}
                    </span>
                  ))}
                  {p.defect && (
                    <a className="testrun-chip" href={p.defect} target="_blank" rel="noopener noreferrer">
                      <ArrowSquareOut size={13} /> {t("Fehler", "Defect")} {p.defect.split("/").pop()}
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="muted">{t("Keine fehlgeschlagenen oder blockierten Testfälle.", "No failed or blocked cases.")}</p>
        )}
      </div>
      {!!report.flaky?.length && (
        <div>
          <h5>{t("Wackelig – erst beim Wiederholen bestanden", "Flaky – passed only on a retry")}</h5>
          <div className="testrun-problems">
            {report.flaky.map((f) => (
              <div key={f.rowId} className="testrun-problem">
                <div className="testrun-problem-head">
                  <span className="testrun-flaky">{t("Wackelig", "Flaky")}</span>
                  <b>{f.title}</b>
                  <span className="muted">{t(`${f.attempts} Versuche`, `${f.attempts} attempts`)}</span>
                  <button type="button" className="button compact" onClick={() => onOpenCase(f.rowId)}>
                    {t("Öffnen", "Open")}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {!!report.unmatched?.length && (
        <div>
          <h5>{t("Tests ohne Testfall", "Tests without a test case")}</h5>
          <p className="muted">
            {t(
              "Diese Tests aus der Pipeline passen zu keinem Testfall. Nenne die Fall-ID im Testnamen (z. B. TC-12) oder trage den Testnamen als Automatisierungs-ID ein.",
              "These tests from the pipeline match no test case. Put the case ID in the test name (e.g. TC-12) or enter the test name as Automation ID.",
            )}
          </p>
          <ul className="testrun-unmatched">
            {report.unmatched.map((n) => (
              <li key={n}>
                <code>{n}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h5>{t("Nach Suite", "By suite")}</h5>
        <div className="testruns-table-wrap">
          <table className="testruns-table testrun-suite-table">
            <thead>
              <tr>
                <th>{t("Suite", "Suite")}</th>
                {ORDER.map((k) => (
                  <th key={k} className="testrun-num">
                    {names[k]}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {report.suites.map((s) => (
                <tr key={s.name || "-"}>
                  <td>{s.name || t("Ohne Suite", "No suite")}</td>
                  {ORDER.map((k) => (
                    <td key={k} className="testrun-num">
                      {s.counts[k] || "–"}
                    </td>
                  ))}
                  <td className="testruns-results">
                    <ResultBar counts={s.counts} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="testrun-copy">
        <button
          type="button"
          className="button compact"
          onClick={() => {
            navigator.clipboard?.writeText(summary).then(
              () => setCopied("done"),
              () => setCopied("select"),
            ) ?? setCopied("select");
          }}
        >
          <Copy size={15} /> {copied === "done" ? t("Kopiert", "Copied") : t("Zusammenfassung kopieren", "Copy summary")}
        </button>
        {copied === "select" && <textarea readOnly className="testrun-summary-text" value={summary} onFocus={(e) => e.currentTarget.select()} autoFocus />}
      </div>
    </div>
  );
}

// A run started for a pipeline (lib/test-pipelines.ts): waiting for its
// report, or why it could not be started, with Try again.
function PipelineBanner({
  pipeline,
  editable,
  busy,
  onRetry,
}: {
  pipeline: NonNullable<RunSummary["pipeline"]>;
  editable: boolean;
  busy: boolean;
  onRetry: () => void;
}) {
  const t = useT();
  const reasons: Record<string, string> = {
    token: t("das Token wurde abgelehnt", "the token was refused"),
    notfound: t("Pipeline oder Workflow nicht gefunden", "pipeline or workflow not found"),
    inputs: t("die Pipeline nimmt die Eingaben flowplan_run und environment nicht an", "the pipeline does not accept the inputs flowplan_run and environment"),
    network: t("der Dienst war nicht erreichbar", "the service could not be reached"),
    notconnected: t("keine Pipeline verbunden", "no pipeline connected"),
  };
  const reason = pipeline.error ? reasons[pipeline.error] || t(`der Dienst antwortete ${pipeline.error.replace("status:", "")}`, `the service answered ${pipeline.error.replace("status:", "")}`) : "";
  return (
    <div className={`testrun-pipeline testrun-pipeline-${pipeline.state || "waiting"}`} role="status">
      <span>
        {pipeline.state === "error"
          ? t(`Die Pipeline konnte nicht gestartet werden: ${reason}.`, `The pipeline could not be started: ${reason}.`)
          : pipeline.state === "starting"
            ? t("Pipeline wird gestartet …", "Starting the pipeline …")
            : t("Warte auf die Pipeline – ihre Ergebnisse erscheinen hier, sobald sie fertig ist.", "Waiting for the pipeline – its results appear here when it is done.")}
      </span>
      {pipeline.url && (
        <a href={pipeline.url} target="_blank" rel="noopener noreferrer">
          {t("Pipeline öffnen", "Open pipeline")}
        </a>
      )}
      {editable && pipeline.state === "error" && (
        <button type="button" className="button compact" disabled={busy} onClick={onRetry}>
          {t("Erneut versuchen", "Try again")}
        </button>
      )}
    </div>
  );
}
