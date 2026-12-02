import { test, expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FIXED_TIME, STORAGE_FILE, openApp, settle, visualState } from "./shared";

// Key screens of the app against the baselines in __screenshots__. The
// content is seeded once (global-setup.ts), the clock stands still, and
// animations are off, so a difference means the screen changed.
//
// The order matters: the start page and the search list recently opened and
// edited pages, so those screens come first, before any page is opened
// (Playwright runs the tests of a file in order, one worker).
//
// Update the baselines after an intended change: npm run test:visual:update

test.use({ storageState: STORAGE_FILE });

const shot = (page: Page, name: string) => expect(page).toHaveScreenshot(`${name}.png`);

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

test.describe("before any page is opened", () => {
  test("home", async ({ page }) => {
    await openApp(page, "#home");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await shot(page, "home");
  });

  test("home, dark", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openApp(page, "#home");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await shot(page, "home-dark");
  });

  test("command palette", async ({ page }) => {
    await openApp(page, "#home");
    await page.keyboard.press("ControlOrMeta+k");
    const input = page.getByLabel("Suchen oder Befehl");
    await expect(input).toBeFocused();
    await input.fill("Pro");
    await expect(page.getByRole("dialog", { name: "Schnellsuche" })).toContainText("Projektbriefing");
    await settle(page);
    await shot(page, "command-palette");
  });

  test("settings: landing page", async ({ page }) => {
    await openApp(page, "#settings");
    await expect(page.getByRole("link", { name: /^Konto & Sicherheit/ })).toBeVisible();
    await settle(page);
    await shot(page, "settings-home");
  });

  test("settings: account", async ({ page }) => {
    await openApp(page, "#settings/account");
    await expect(page.getByRole("heading", { name: "Konto & Sicherheit", level: 1 })).toBeVisible();
    await settle(page);
    await shot(page, "settings-account");
  });

  test("settings: workspace", async ({ page }) => {
    await openApp(page, "#settings/workspace");
    await expect(page.getByRole("heading", { name: "Allgemein", level: 1 })).toBeVisible();
    await settle(page);
    await shot(page, "settings-workspace");
  });

  test.describe("phone", () => {
    test.use(PHONE);

    test("home with the tab bar", async ({ page }) => {
      await openApp(page, "#home");
      await expect(page.locator(".mobile-tab-bar")).toBeVisible();
      await shot(page, "phone-home");
    });

    test("settings: landing page as a list", async ({ page }) => {
      await openApp(page, "#settings");
      await expect(page.getByRole("link", { name: /^Konto & Sicherheit/ })).toBeVisible();
      await settle(page);
      await shot(page, "phone-settings-home");
    });

    test("navigation drawer, dark", async ({ page }) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await openApp(page, "#home");
      await page.locator(".mobile-tab-bar").getByRole("button", { name: "Navigation öffnen", exact: true }).click();
      await expect(page.locator("aside.sidebar")).toBeVisible();
      await settle(page);
      await shot(page, "phone-drawer-dark");
    });
  });

  test.describe("signed out", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("sign-in", async ({ page }) => {
      await page.clock.setFixedTime(FIXED_TIME);
      await page.goto(`${visualState().origin}/login`);
      // A first visit: the fastest way first, e-mail and password a tap away.
      await expect(page.getByRole("heading", { name: "Willkommen zurück." })).toBeVisible();
      await expect(page.locator(".login-ways:not([data-pending])")).toBeVisible();
      await settle(page);
      await shot(page, "sign-in");
    });
  });
});

test.describe("pages", () => {
  test("document", async ({ page }) => {
    await openApp(page, `#page=${visualState().documentId}`);
    await expect(page.getByLabel("Dokumentinhalt", { exact: true })).toContainText("Ziele für das Quartal");
    await shot(page, "document");
  });

  test("database table", async ({ page }) => {
    await openApp(page, `#page=${visualState().databaseId}`);
    await expect(page.locator(".data-table")).toContainText("Release vorbereiten");
    await shot(page, "database-table");
  });

  test("database board", async ({ page }) => {
    await openApp(page, `#page=${visualState().databaseId}`);
    await page.getByRole("button", { name: "Board", exact: true }).click();
    await expect(page.locator(".board")).toContainText("Release vorbereiten");
    await settle(page);
    await shot(page, "database-board");
  });

  test("database board, dark", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    await openApp(page, `#page=${visualState().databaseId}`);
    await page.getByRole("button", { name: "Board", exact: true }).click();
    await expect(page.locator(".board")).toContainText("Release vorbereiten");
    await settle(page);
    await shot(page, "database-board-dark");
  });

  test.describe("English", () => {
    test.use({ locale: "en-US", extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" } });
    test("document", async ({ page }) => {
      await openApp(page, `#page=${visualState().documentId}`);
      await expect(page.getByLabel("Document content", { exact: true })).toContainText("Ziele für das Quartal");
      await shot(page, "document-en");
    });
  });

  test.describe("French", () => {
    test.use({ locale: "fr-FR", extraHTTPHeaders: { "Accept-Language": "fr-FR,fr;q=0.9" } });
    test("database table", async ({ page }) => {
      await openApp(page, `#page=${visualState().databaseId}`);
      await expect(page.locator(".data-table")).toContainText("Release vorbereiten");
      await shot(page, "database-table-fr");
    });
  });

  test.describe("phone", () => {
    test.use(PHONE);
    test("document", async ({ page }) => {
      await openApp(page, `#page=${visualState().documentId}`);
      await expect(page.locator(".mobile-tab-bar")).toBeVisible();
      await expect(page.getByLabel("Dokumentinhalt", { exact: true })).toContainText("Ziele für das Quartal");
      await shot(page, "phone-document");
    });
  });
});

// Last: the agent appears in the tree only from here on, so the screens
// above stay as they were.
test.describe("agent page", () => {
  // An agent with one answer (tests/visual/global-setup.ts: the fake
  // runtime's script), its times fixed like the seeded pages'.
  let agentId: string | null = null;
  async function agent(page: Page) {
    if (agentId) return agentId;
    const { origin, workspaceId, spaceId, dataDir } = visualState();
    const command = async (data: Record<string, unknown>) => {
      const response = await page.request.post(`${origin}/api/command`, { headers: { origin }, data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    await command({ action: "admin.ai", settings: { enabled: true, guests: true, semanticSearch: false, provider: { kind: "ollama", baseUrl: "http://127.0.0.1:9", model: "chat", embeddingModel: "embed" } } });
    const id = (await command({ action: "agent.create", workspaceId, spaceId, title: "Projekt-Assistent" })).id as string;
    await command({ action: "agent.update", pageId: id, description: "Beantwortet Fragen zu den Projekten und schlägt Aufgaben vor." });
    await command({ action: "agent.activate", pageId: id });
    const chat = await page.request.post(`${origin}/api/agents/${id}/chat`, { headers: { origin }, data: { message: "Was ist im Projekte-Board noch offen?" } });
    expect(chat.ok(), await chat.text()).toBe(true);
    const db = new DatabaseSync(join(dataDir, "flowplan.sqlite"));
    try {
      db.exec("PRAGMA busy_timeout = 15000");
      const at = FIXED_TIME.getTime() - 60_000;
      db.prepare("UPDATE agent_messages SET created_at=? WHERE conversation_id IN (SELECT id FROM agent_conversations WHERE page_id=?)").run(at, id);
      db.prepare("UPDATE agent_versions SET saved_at=? WHERE page_id=?").run(at, id);
    } finally {
      db.close();
    }
    agentId = id;
    return id;
  }

  test("agent chat", async ({ page }) => {
    const id = await agent(page);
    await openApp(page, `#page=${id}`);
    await expect(page.locator(".agent-answer")).toContainText("Release vorbereiten");
    await expect(page.locator(".agent-proposal")).toContainText("Release-Notizen prüfen");
    await settle(page);
    await shot(page, "agent-chat");
  });

  test("agent setup, dark", async ({ page }) => {
    const id = await agent(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await openApp(page, `#page=${id}&tab=setup`);
    await expect(page.getByLabel("Modell", { exact: true })).toBeAttached();
    await expect(page.locator(".agent-versions")).toContainText("Version 3");
    await settle(page);
    await shot(page, "agent-setup-dark");
  });

  test("agent chat, dark", async ({ page }) => {
    const id = await agent(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await openApp(page, `#page=${id}`);
    await expect(page.locator(".agent-answer")).toContainText("Release vorbereiten");
    await settle(page);
    await shot(page, "agent-chat-dark");
  });
});
