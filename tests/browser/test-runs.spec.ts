import { test, expect, type Browser, type Page } from "@playwright/test";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

// Test plans and runs (openspec/changes/add-test-plans): a test plan from the
// New page dialog with its requirements database, a new suite, a run recorded
// with the keyboard (Failed needs a defect link), the run kept open across a
// reload by its address, the report after completing, and both themes.
// Desktop and phone (390 px) projects.
const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";

test("a test plan from the New page dialog to a run's report", async ({ page }, info) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.request.post("/api/auth/demo", { headers: { origin } });
  await page.request.post("/api/command", { headers: { origin }, data: { action: "profile.onboarded" } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const command = async (data: Record<string, unknown>) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const stamp = `${info.project.name} ${Date.now()}`;
  const stories = await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `User Stories ${stamp}`, kind: "database", databaseKind: "empty" });

  // New page → Database → Test plan, with the stories as requirements.
  await page.goto("/#home");
  await page.goto("about:blank");
  await page.goto("/#new");
  const dialog = page.getByRole("dialog", { name: "Neue Seite" });
  await dialog.getByLabel("Name").fill(`Reklamationen ${stamp}`);
  await dialog.getByRole("radio", { name: "Datenbank", exact: true }).click();
  await dialog.getByLabel("Art der Datenbank").selectOption({ label: "Testplan" });
  await dialog.getByLabel("Anforderungen").selectOption({ label: `User Stories ${stamp}` });
  await dialog.getByRole("button", { name: "Seite erstellen" }).click();
  await expect(page.locator(".page-title")).toHaveValue(`Reklamationen ${stamp}`, { timeout: 30_000 });
  const plan = new URLSearchParams((await page.evaluate(() => location.hash)).slice(1)).get("page")!;
  const schema = (await (await page.request.get(`/api/pages/${plan}`)).json()).database;
  expect(schema.fields.map((f: { id: string }) => f.id)).toEqual(["key", "title", "suite", "priority", "pre", "steps", "expected", "requirement", "link", "automation", "automationId", "lastResult"]);
  expect(schema.fields.find((f: { id: string }) => f.id === "requirement").relationPage).toBe(stories.id);
  expect(schema.views.map((v: { type: string; groupBy?: string }) => [v.type, v.groupBy ?? null])).toEqual([
    ["table", "suite"],
    ["testrun", null],
  ]);

  // New suite: an empty group at once; the same name again is refused.
  await page.getByRole("button", { name: "Neue Suite" }).click();
  const suiteDialog = page.getByRole("dialog", { name: "Neue Suite" });
  await suiteDialog.getByLabel("Name").fill("Abschluss und Bericht");
  await suiteDialog.getByRole("button", { name: "Suite anlegen" }).click();
  await expect(suiteDialog).toBeHidden();
  await expect(page.getByText("Abschluss und Bericht", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Neue Suite" }).click();
  await suiteDialog.getByLabel("Name").fill("abschluss und bericht");
  await suiteDialog.getByRole("button", { name: "Suite anlegen" }).click();
  await expect(suiteDialog.getByRole("alert")).toContainText("gibt es schon");
  await suiteDialog.getByRole("button", { name: /Schließen|Abbrechen/ }).first().click();

  for (const [title, suite] of [
    ["Reklamation erfassen", "Suite 1"],
    ["Ohne Chargennummer ablehnen", "Suite 1"],
    ["Abschluss braucht eine Lösung", "Abschluss und Bericht"],
  ])
    await command({ action: "row.create", pageId: plan, cells: { title, suite, steps: "Öffnen\nSpeichern", expected: "Gespeichert" } });

  // The Runs view: start a run.
  await page.goto(`/#page=${plan}&view=runs`);
  await expect(page.getByText("Noch keine Testläufe.")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Testlauf starten" }).click();
  const start = page.getByRole("dialog", { name: "Testlauf starten" });
  await start.getByLabel("Name").fill("Regression 1.6");
  await start.getByLabel("Build oder Version").fill("1.6.0-rc1");
  await expect(start.getByText("3 Testfälle.", { exact: false })).toBeVisible();
  await start.getByRole("button", { name: "Testlauf starten" }).click();
  await expect(start).toBeHidden();
  const cases = page.getByRole("navigation", { name: "Testfälle dieses Laufs" });
  await expect(cases).toBeVisible();
  await expect(page).toHaveURL(/&run=[0-9a-f-]{36}$/);
  await shot(page, `testrun-execute-${info.project.name}`);

  // P records Passed and moves on; F without a defect link is stopped.
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("p");
  await expect(cases.locator(".testrun-dot-passed")).toHaveCount(1);
  await page.keyboard.press("f");
  await expect(page.locator(".testrun-error")).toContainText("Link zum Fehler");
  await page.getByLabel("Link zum Fehler").fill("https://example.test/bugs/42");
  await page.getByLabel("Tatsächliches Ergebnis").fill("Fehler 500 beim Speichern");
  await page.getByRole("group", { name: "Ergebnis" }).getByRole("button", { name: /Fehlgeschlagen/ }).click();
  await expect(cases.locator(".testrun-dot-failed")).toHaveCount(1);
  await page.locator("body").click({ position: { x: 1, y: 1 } });
  await page.keyboard.press("b");
  await expect(cases.locator(".testrun-dot-blocked")).toHaveCount(1);

  // A reload keeps the run open.
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Testfälle dieses Laufs" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("navigation", { name: "Testfälle dieses Laufs" }).locator(".testrun-dot-failed")).toHaveCount(1);

  // Complete: the report with its pass rate and the failed case.
  await page.getByRole("button", { name: "Testlauf abschließen" }).click();
  await expect(page.locator(".testrun-rate")).toContainText("33 %");
  await expect(page.getByText("1 Testfall fehlgeschlagen")).toBeVisible();
  await expect(page.locator(".testrun-report")).toContainText("Ohne Chargennummer ablehnen");
  await expect(page).toHaveURL(/&report=1$/);
  await page.getByRole("button", { name: "Zusammenfassung kopieren" }).click();
  const copied = page.getByRole("button", { name: "Kopiert" });
  const fallback = page.locator(".testrun-summary-text");
  await expect(copied.or(fallback)).toBeVisible();
  if (await fallback.isVisible()) await expect(fallback).toHaveValue(/Regression 1\.6 · 1\.6\.0-rc1[\s\S]*Fehlgeschlagen: Ohne Chargennummer ablehnen \(https:\/\/example\.test\/bugs\/42\)/);
  await shot(page, `testrun-report-${info.project.name}`);

  // Back in the list: the run is completed and opens its report.
  await page.getByRole("button", { name: "Alle Testläufe" }).click();
  await expect(page.getByText("Abgeschlossen").first()).toBeVisible();
  await expect(page).not.toHaveURL(/&run=/);
  // Last result on the test cases.
  const rows = (await (await page.request.get(`/api/pages/${plan}`)).json()).rows as { cells: Record<string, string> }[];
  expect(rows.map((r) => r.cells.lastResult).sort()).toEqual(["Bestanden", "Blockiert", "Fehlgeschlagen"]);
  // No horizontal scrolling on the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(errors).toEqual([]);
});

// Screenshots in both themes (test-results), for review; not baselines.
async function shot(page: Page, name: string) {
  for (const scheme of ["light", "dark"] as const) {
    await page.evaluate((s) => document.documentElement.setAttribute("data-theme", s), scheme);
    await page.waitForTimeout(150);
    await page.screenshot({ path: `test-results/${name}-${scheme}.png`, fullPage: false });
  }
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
}

function account(name: string, groups: string[] = []) {
  const db = new DatabaseSync(join(process.env.FLOWPLAN_DATA_DIR!, "flowplan.sqlite"));
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  const uid = randomUUID();
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO users(id,subject,name,email,onboarded_at,email_verified) VALUES(?,?,?,?,?,1)").run(uid, `testruns:${uid}`, name, `${uid}@example.test`, Date.now());
  db.prepare("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)").run(createHash("sha256").update(token).digest("hex"), uid, JSON.stringify(groups), Date.now() + 600_000);
  db.close();
  return token;
}
async function signedIn(browser: Browser, token: string) {
  const context = await browser.newContext({
    locale: "de-DE",
    extraHTTPHeaders: { "Accept-Language": "de-DE,de;q=0.9" },
    viewport: { width: 1440, height: 1000 },
    storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: "flowplan-offline-offer", value: "never" }] }] },
  });
  await context.addCookies([{ name: "flowplan_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
  return context;
}

test("test plans switched off for the instance: no Test plan kind, the Runs view shows a notice, runs are kept", async ({ browser }, info) => {
  test.skip(!process.env.FLOWPLAN_DATA_DIR, "Needs the test server data directory.");
  test.skip(info.project.name !== "desktop", "Instance settings are global.");
  test.setTimeout(150_000);
  const context = await signedIn(browser, account("Testplan Admin", ["flowplan-admins"]));
  const page = await context.newPage();
  const command = async (data: Record<string, unknown>) => {
    const response = await page.request.post(`${origin}/api/command`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  try {
    await page.goto(`${origin}/`);
    await expect(page.getByRole("button", { name: /Neue Seite/ }).first()).toBeVisible({ timeout: 30_000 });
    const boot = await (await page.request.get(`${origin}/api/bootstrap`)).json();
    const plan = await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: "Abgeschalteter Testplan", kind: "database", databaseKind: "testplan" });
    await command({ action: "row.create", pageId: plan.id, cells: { title: "Ein Fall", suite: "Suite 1" } });
    const run = await command({ action: "testrun.start", pageId: plan.id, name: "Vorher" });
    await command({ action: "admin.settings", settings: { modulesOff: ["testplans"] } });

    // A fresh load (not just a new hash), so the app reads the instance's
    // switches again; the view leaves the address once opened.
    await page.goto("about:blank");
    await page.goto(`${origin}/#page=${plan.id}&view=runs`);
    await expect(page.getByText("Testpläne sind auf dieser Instanz ausgeschaltet.", { exact: false })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Testlauf starten" })).toHaveCount(0);
    await page.goto("about:blank");
    await page.goto(`${origin}/#new`);
    const dialog = page.getByRole("dialog", { name: "Neue Seite" });
    await dialog.getByRole("radio", { name: "Datenbank", exact: true }).click();
    await expect(dialog.getByLabel("Art der Datenbank").locator("option", { hasText: "Testplan" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Abbrechen" }).click();

    await command({ action: "admin.settings", settings: { modulesOff: [] } });
    const runs = await (await page.request.get(`${origin}/api/test-runs?page=${plan.id}`)).json();
    expect(runs.runs.map((r: { id: string }) => r.id)).toEqual([run.id]);
  } finally {
    await page.request.post(`${origin}/api/command`, { headers: { origin }, data: { action: "admin.settings", settings: { modulesOff: [] } } });
    await context.close();
  }
});

test("automated results: an imported report shows CI and flaky; a pipeline connects and offers Run automated tests", async ({ browser }, info) => {
  test.skip(!process.env.FLOWPLAN_DATA_DIR, "Needs the test server data directory.");
  test.skip(info.project.name !== "desktop", "One run is enough for the import.");
  test.setTimeout(150_000);
  const context = await signedIn(browser, account("CI Owner"));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const command = async (data: Record<string, unknown>) => {
    const response = await page.request.post(`${origin}/api/command`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  try {
    await page.goto(`${origin}/`);
    await expect(page.getByRole("button", { name: /Neue Seite/ }).first()).toBeVisible({ timeout: 30_000 });
    const boot = await (await page.request.get(`${origin}/api/bootstrap`)).json();
    const plan = await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: "CI Testplan", kind: "database", databaseKind: "testplan" });
    const schema = (await (await page.request.get(`${origin}/api/pages/${plan.id}`)).json()).database;
    const prefix = schema.fields.find((f: { id: string }) => f.id === "key").prefix;
    for (const title of ["Anmelden", "Speichern", "Abmelden"]) await command({ action: "row.create", pageId: plan.id, cells: { title, suite: "Suite 1" } });
    const { token } = await command({ action: "token.create", name: "GitHub Actions", scope: "testresults", pageId: plan.id });
    const imported = await page.request.post(`${origin}/api/test-runs/import?page=${plan.id}&pipeline=Nightly&build=abc123`, {
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      data: {
        tests: [
          { name: `${prefix}-1 signs in`, status: "passed" },
          { name: `${prefix}-2 saves`, status: "passed", attempts: 2 },
          { name: `${prefix}-3 signs out`, status: "failed", message: "Timeout" },
          { name: "a test without a case", status: "passed" },
        ],
      },
    });
    expect(imported.ok(), await imported.text()).toBe(true);

    await page.goto("about:blank");
    await page.goto(`${origin}/#page=${plan.id}&view=runs`);
    await expect(page.locator(".testrun-ci", { hasText: "CI" })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Nightly · abc123" }).click();
    // A completed run opens its report; the case list is in the run view.
    await page.getByRole("group", { name: "Ansicht des Testlaufs" }).getByRole("button", { name: "Ausführen" }).click();
    const cases = page.getByRole("navigation", { name: "Testfälle dieses Laufs" });
    await expect(cases.locator(".testrun-flaky", { hasText: "Wackelig" })).toHaveCount(1);
    await page.getByRole("group", { name: "Ansicht des Testlaufs" }).getByRole("button", { name: "Bericht" }).click();
    await expect(page.getByText("Wackelig – erst beim Wiederholen bestanden")).toBeVisible();
    await expect(page.getByText("Tests ohne Testfall")).toBeVisible();
    await expect(page.locator(".testrun-unmatched")).toContainText("a test without a case");
    await shot(page, "testrun-ci-report");

    // Connect a pipeline in the database's tools menu.
    await page.getByRole("button", { name: "Alle Testläufe" }).click();
    await page.getByRole("button", { name: "Weitere Werkzeuge" }).first().click();
    await page.getByRole("menuitem", { name: "Pipeline für automatisierte Tests" }).click();
    const dialog = page.getByRole("dialog", { name: "Pipeline für automatisierte Tests" });
    await dialog.getByRole("textbox", { name: "Repository", exact: true }).fill("acme/app");
    await dialog.getByRole("textbox", { name: "Workflow-Datei", exact: true }).fill("tests.yml");
    await dialog.getByLabel("Zugriffstoken", { exact: false }).first().fill("github_pat_not_a_real_token_0123456789");
    await dialog.getByRole("button", { name: "Verbinden" }).click();
    await expect(dialog.getByText("Token gespeichert")).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Pipeline öffnen" })).toHaveAttribute("href", "https://github.com/acme/app/actions/workflows/tests.yml");
    await dialog.getByRole("button", { name: /Schließen/ }).first().click();

    // Start run offers Run automated tests (not pressed: it would call GitHub).
    await page.goto("about:blank");
    await page.goto(`${origin}/#page=${plan.id}&view=runs`);
    await page.getByRole("button", { name: "Testlauf starten" }).click();
    const start = page.getByRole("dialog", { name: "Testlauf starten" });
    await expect(start.getByRole("button", { name: "Automatisierte Tests starten" })).toBeVisible();
    await start.getByRole("button", { name: /Schließen/ }).first().click();

    // A run whose pipeline refused the token: the reason and Try again.
    const failed = await command({ action: "testrun.start", pageId: plan.id, name: "Pipeline run" });
    const db = new DatabaseSync(join(process.env.FLOWPLAN_DATA_DIR!, "flowplan.sqlite"));
    db.exec("PRAGMA busy_timeout=5000;");
    db.prepare("UPDATE test_runs SET source='pipeline',pipeline=? WHERE id=?").run(JSON.stringify({ provider: "github", state: "error", error: "token", url: "https://github.com/acme/app/actions/workflows/tests.yml" }), failed.id);
    db.close();
    await page.goto("about:blank");
    await page.goto(`${origin}/#page=${plan.id}&view=runs&run=${failed.id}`);
    await expect(page.getByRole("status").filter({ hasText: "das Token wurde abgelehnt" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Erneut versuchen" })).toBeVisible();
    await shot(page, "testrun-pipeline-error");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
