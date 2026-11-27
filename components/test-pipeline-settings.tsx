"use client";
// The pipeline of a test plan (lib/test-pipelines.ts): a GitHub Actions
// workflow or an Azure Pipelines pipeline that "Run automated tests" starts.
// The token is sent once and never shown again.
import { useEffect, useState } from "react";
import { serverMessage } from "@/lib/server-message";
import { useT } from "./i18n";
import { Select } from "./select";
import { CONTROL, StatusBadge } from "./settings-ui";
import { api } from "./ui";

type Provider = "github" | "azure";
type Settings =
  | { connected: false }
  | { connected: true; provider: Provider; config: Record<string, string | number>; hasToken: boolean; web: string; fileUrl: string };

export function TestPipelineSettings({ pageId, editable, act }: { pageId: string; editable: boolean; act: (b: Record<string, unknown>) => Promise<unknown> }) {
  const t = useT();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [provider, setProvider] = useState<Provider>("github");
  const [form, setForm] = useState<Record<string, string>>({ branch: "main" });
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async () => {
    try {
      const s = await api<Settings>(`/api/test-pipeline?page=${pageId}`);
      setSettings(s);
      if (s.connected) {
        setProvider(s.provider);
        setForm(Object.fromEntries(Object.entries(s.config).map(([k, v]) => [k, String(v)])));
      }
    } catch (e) {
      setError(serverMessage((e as Error).message));
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageId]);
  const field = (key: string, label: string, placeholder: string, hint?: string) => (
    <label>
      {label}
      <input className={CONTROL.md} value={form[key] || ""} placeholder={placeholder} disabled={!editable} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
      {hint && <small className="muted">{hint}</small>}
    </label>
  );
  const connected = settings?.connected ? settings : null;
  return (
    <div className="test-pipeline-settings">
      <p className="muted">
        {t(
          "„Automatisierte Tests starten“ beim Start eines Testlaufs startet diese Pipeline mit der ID des Laufs (Eingabe flowplan_run, dazu environment); die Pipeline sendet ihre Ergebnisse dann in diesen Lauf. Die Tests bleiben in eurem Repository und laufen in eurer Pipeline.",
          "“Run automated tests” when starting a run starts this pipeline with the run's ID (input flowplan_run, plus environment); the pipeline then sends its results into that run. The tests stay in your repository and run in your pipeline.",
        )}
      </p>
      {connected && (
        <p>
          <StatusBadge tone="ok">{connected.provider === "github" ? "GitHub Actions" : "Azure Pipelines"}</StatusBadge>{" "}
          <a href={connected.web} target="_blank" rel="noopener noreferrer">
            {t("Pipeline öffnen", "Open pipeline")}
          </a>{" "}
          · {connected.hasToken ? t("Token gespeichert", "Token saved") : t("Kein Token", "No token")}
        </p>
      )}
      {/* POST to the no-script page: a password field never ends up in a URL. */}
      <form
        method="post"
        action="/api/auth/no-script"
        className="test-pipeline-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            const config =
              provider === "github"
                ? { repo: form.repo, workflow: form.workflow, branch: form.branch || "main", host: form.host || "" }
                : { organization: form.organization, project: form.project, pipelineId: form.pipelineId, branch: form.branch || "main", host: form.host || "" };
            await act({ action: "testpipeline.connect", provider, config, ...(token ? { token } : {}) });
            setToken("");
            await load();
          } catch (err) {
            setError(serverMessage((err as Error).message));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          {t("Dienst", "Service")}
          <Select className={CONTROL.md} value={provider} disabled={!editable} onChange={(e) => setProvider(e.target.value as Provider)} aria-label={t("Pipeline-Dienst", "Pipeline service")}>
            <option value="github">GitHub Actions</option>
            <option value="azure">Azure Pipelines</option>
          </Select>
        </label>
        {provider === "github" ? (
          <>
            {field("repo", t("Repository", "Repository"), "acme/app")}
            {field("workflow", t("Workflow-Datei", "Workflow file"), "tests.yml")}
          </>
        ) : (
          <>
            {field("organization", t("Organisation", "Organization"), "contoso")}
            {field("project", t("Projekt", "Project"), "Complaints")}
            {field("pipelineId", t("Pipeline-ID", "Pipeline ID"), "42")}
          </>
        )}
        {field("branch", t("Branch", "Branch"), "main")}
        {field(
          "host",
          t("Eigener Server (optional)", "Own server (optional)"),
          provider === "github" ? "github.example.com" : "devops.example.com/DefaultCollection",
          t("Leer für github.com bzw. dev.azure.com. Andere Server muss die Administration freigeben.", "Empty for github.com or dev.azure.com. Other servers must be allowed by the administration."),
        )}
        <label>
          {t("Zugriffstoken", "Access token")}
          <input
            className={CONTROL.md}
            type="password"
            autoComplete="off"
            value={token}
            disabled={!editable}
            placeholder={connected?.hasToken ? t("Leer lassen, um das gespeicherte zu behalten", "Leave empty to keep the saved one") : ""}
            onChange={(e) => setToken(e.target.value)}
          />
          <small className="muted">
            {provider === "github"
              ? t("Fein abgestuftes Token nur für dieses Repository, Berechtigung „Actions: Read and write“.", "Fine-grained token for this repository only, permission “Actions: Read and write”.")
              : t("Persönliches Zugriffstoken nur für diese Organisation, Bereich „Build: Read & execute“.", "Personal access token for this organization only, scope “Build: Read & execute”.")}
          </small>
        </label>
        {error && (
          <p className="testrun-error" role="alert">
            {error}
          </p>
        )}
        {editable && (
          <div className="form-actions">
            <button className="button primary" disabled={busy}>
              {connected ? t("Speichern", "Save") : t("Verbinden", "Connect")}
            </button>
            {connected && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await act({ action: "testpipeline.disconnect" });
                    setForm({ branch: "main" });
                    await load();
                  } catch (err) {
                    setError(serverMessage((err as Error).message));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {t("Trennen", "Disconnect")}
              </button>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
