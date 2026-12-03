import { test, expect, type Page } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { keepInstanceAi } from "./instance-ai";
import { startFakeRuntime, type FakeRunContext } from "../helpers/fake-agents-runtime";

// Agent pages in the browser (openspec add-agents tasks 5.2, 5.3, 6.1, 6.2,
// 7.2) against a fake personal-agents (tests/helpers/fake-agents-runtime.ts)
// whose script calls Flowplan's MCP endpoint with the run token, as the real
// runtime does: New → Agent opens Setup and the agent is in the tree; tool
// modes and context are saved and come back after a reload; a version is
// restored and the draft activated (the tree's dot); a message streams its
// steps and answer, a suggested record is applied and lands in the
// database; an editor opens the run in Activity. A schedule set in Setup
// shows on the agent's header (task 8.3). Mentions switched on in Setup: a
// page comment mentioning the agent gets its reply live (task 9.5). A member
// outside the access list sees Setup read only and a disabled chat box.
// Ask AI (task 10.1): the agent picked in the panel on a page of its context
// answers there, and the conversation is on the agent's Chat tab.
//
// The server learns the fake runtime's address from e2e-agents.json in its
// data directory (lib/agents/config.ts: only on servers that take the demo
// sign-in).

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const dataDir = process.env.FLOWPLAN_DATA_DIR!;
const runtimeFile = join(dataDir, "e2e-agents.json");

keepInstanceAi();
test.describe.configure({ mode: "serial" });

type Fake = Awaited<ReturnType<typeof startFakeRuntime>>;
let fake: Fake;
// What the fake model does in the next turn.
const script = { databaseId: "", titleField: "", planId: "", slow: false, reply: "" };

// Flowplan's MCP endpoint as personal-agents calls it: directly, on the
// internal network (Host flowplan:3000), never through the public address.
function mcp(token: string, method: string, params: Record<string, unknown>) {
  const url = new URL("/api/mcp", origin);
  const body = JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method, params });
  return new Promise<{ result?: { content: { text: string }[]; isError?: boolean; structuredContent?: { flowplanSuggestion?: { id: string; summary: string } } } }>((resolve, reject) => {
    const req = httpRequest(
      { host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers: { host: "flowplan:3000", authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
      (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error(`MCP answered ${res.statusCode}: ${text.slice(0, 200)}`));
          }
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
let call = 0;
async function callTool(ctx: FakeRunContext, name: string, args: Record<string, unknown>) {
  const callId = `c${++call}`;
  ctx.emit({ type: "tool-call", callId, tool: name, input: args });
  const answer = await mcp(ctx.body.runToken, "tools/call", { name, arguments: args });
  if (!answer.result) throw new Error(`MCP: ${JSON.stringify(answer)}`);
  const text = answer.result.content.map((c) => c.text).join("\n");
  ctx.emit(answer.result.isError ? { type: "tool-error", callId, tool: name, error: text } : { type: "tool-result", callId, tool: name, preview: text.slice(0, 500) });
  const s = answer.result.structuredContent?.flowplanSuggestion;
  if (s) ctx.emit({ type: "suggestion", callId, tool: name, suggestionId: s.id, summary: s.summary });
  return text;
}

test.beforeAll(async () => {
  fake = await startFakeRuntime({
    script: async (ctx) => {
      // A mention (task 9.5): a plain answer after a moment, no tools.
      if (ctx.body.context.trigger === "mention" || ctx.body.context.trigger === "ask") {
        await new Promise((r) => setTimeout(r, 800));
        ctx.emit({ type: "text", text: script.reply });
        return;
      }
      ctx.emit({ type: "step", n: 1, finishReason: "tool-calls" });
      await callTool(ctx, "query_database", { databaseId: script.databaseId });
      if (script.slow) await new Promise((r) => setTimeout(r, 600));
      await callTool(ctx, "create_record", { databaseId: script.databaseId, properties: { [script.titleField]: "TC-12: 500 instead of 400" } });
      await callTool(ctx, "create_record", { databaseId: script.databaseId, properties: { [script.titleField]: "TC-30: approval does not close" } });
      for (const piece of ["Two cases failed ", "and have no defect yet. ", `See [Defects](#page=${script.databaseId}) `, `and [Elsewhere](#page=${randomUUID()}).`]) {
        ctx.emit({ type: "text", text: piece });
        if (script.slow) await new Promise((r) => setTimeout(r, 150));
      }
      ctx.usage.inputTokens += 900;
      ctx.usage.outputTokens += 120;
    },
  });
  writeFileSync(runtimeFile, JSON.stringify({ url: fake.url, token: fake.token }));
});
test.afterAll(async () => {
  rmSync(runtimeFile, { force: true });
  await fake?.close();
});

async function signIn(page: Page) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async (data: Record<string, unknown>) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  // AI on, with a provider; the models of agents come from personal-agents.
  await command({ action: "admin.ai", settings: { enabled: true, guests: true, semanticSearch: false, provider: { kind: "ollama", baseUrl: "http://127.0.0.1:9", model: "chat", embeddingModel: "embed" } } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  return { command, boot, where: { workspaceId: boot.workspace.id as string, spaceId: boot.spaces[0].id as string } };
}
async function open(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  const welcome = page.getByRole("dialog", { name: "Willkommen bei Flowplan" });
  await welcome.waitFor({ timeout: 3000 }).then(() => page.keyboard.press("Escape"), () => {});
}
function database() {
  const db = new DatabaseSync(join(dataDir, "flowplan.sqlite"));
  db.exec("PRAGMA busy_timeout=5000;");
  return db;
}

test("New → Agent, Setup saved and reloaded, a version restored, the draft activated", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Setup is checked on the desktop; the chat on phones below.");
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { command, where } = await signIn(page);
  const plan = (await command({ action: "page.create", ...where, title: `Testplan ${randomUUID().slice(0, 6)}`, kind: "document" })).id as string;
  await open(page, "#home");

  // New → Agent: the Setup tab opens, the page is in the tree with the robot icon.
  await page.getByRole("button", { name: /Neue Seite/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Neue Seite", exact: true });
  const name = `Release QA ${randomUUID().slice(0, 6)}`;
  await dialog.getByPlaceholder("Wie heißt deine Seite?").fill(name);
  await dialog.getByRole("radio", { name: "Agent" }).click();
  await dialog.getByRole("button", { name: "Seite erstellen" }).click();
  // The agent page's code loads with the first agent.
  await expect(page.getByRole("tab", { name: "Setup" })).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(page).toHaveURL(/tab=setup/);
  const tree = page.locator("aside.sidebar");
  await expect(tree.getByRole("button", { name, exact: true })).toBeVisible();
  await expect(page.locator(".agent-head").getByText("Entwurf")).toBeVisible();
  // The handle is made from the name, shown read only under it.
  await expect(page.locator("#agent-handle")).toContainText(`@${name.toLowerCase().replace(/ /g, "-")}`);

  // Tool modes and the context, saved.
  const records = page.getByRole("radiogroup", { name: "Einträge anlegen und ändern" });
  await records.getByText("Erlaubt").click();
  await page.getByRole("radiogroup", { name: "Kommentieren" }).getByText("Aus").click();
  await page.getByRole("radio", { name: /Ausgewählte Seiten/ }).check();
  await page.getByLabel("Seite hinzufügen").selectOption(plan);
  await page.getByLabel("Anweisungen", { exact: true }).fill("Answer about test runs. Use /release-readiness.");
  await expect(page.getByText("Genutzte Skills: /release-readiness")).toBeVisible();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Gespeichert." })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("tab", { name: "Setup" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("radiogroup", { name: "Einträge anlegen und ändern" }).getByRole("radio", { name: "Erlaubt" })).toBeChecked();
  await expect(page.getByRole("radiogroup", { name: "Kommentieren" }).getByRole("radio", { name: "Aus" })).toBeChecked();
  await expect(page.getByRole("radio", { name: /Ausgewählte Seiten/ })).toBeChecked();
  await expect(page.locator(".agent-picked")).toContainText("Testplan");
  await expect(page.locator(".agent-head")).toContainText("Ändert manches ohne zu fragen");

  // Versions: restore version 1 (the defaults), saved as version 3.
  const versions = page.locator(".agent-versions");
  await expect(versions.getByText("Version 2")).toBeVisible();
  const first = versions.locator("li").filter({ hasText: "Version 1" });
  await first.getByRole("button", { name: "Ansehen" }).click();
  await expect(first.locator("pre")).toContainText("(keine Anweisungen)");
  await first.getByRole("button", { name: "Wiederherstellen" }).click();
  await expect(versions.locator("li").filter({ hasText: "Version 3" })).toContainText("aktuell");
  await expect(page.getByRole("radiogroup", { name: "Einträge anlegen und ändern" }).getByRole("radio", { name: "Fragt zuerst" })).toBeChecked();
  await expect(page.getByRole("radio", { name: /Der ganze Bereich/ })).toBeChecked();

  // Activate: the status, and the dot in the tree.
  await page.locator(".agent-head").getByRole("button", { name: "Aktivieren" }).click();
  await expect(page.locator(".agent-head").getByText("Aktiv", { exact: true })).toBeVisible();
  await expect(page.locator(".agent-head").getByRole("button", { name: "Pausieren" })).toBeVisible();
  await expect(tree.getByRole("button", { name, exact: true }).locator(".agent-live-dot")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the handle follows the name: shown live in Setup, refused when taken or too short, renamed through the page title", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Setup is checked on the desktop.");
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { command, where } = await signIn(page);
  const tag = randomUUID().slice(0, 6);
  const agent = (await command({ action: "agent.create", ...where, title: `Release QA ${tag}` })).id as string;
  await command({ action: "agent.create", ...where, title: `Taken ${tag}` });
  await command({ action: "agent.activate", pageId: agent });
  await open(page, `#page=${agent}&tab=setup`);
  await page.getByRole("tab", { name: "Setup" }).click();

  // No field of its own: the handle is shown read only under the name.
  await expect(page.getByRole("textbox", { name: "Erwähnen als" })).toHaveCount(0);
  const handle = page.locator("#agent-handle");
  await expect(handle).toContainText(`@release-qa-${tag}`);
  const name = page.getByLabel("Name", { exact: true });
  const save = page.getByRole("button", { name: "Speichern", exact: true });

  // Typing changes it live; an active agent warns about the mention and the MCP prompt.
  await name.fill(`Prüfer (Testläufe) ${tag}`);
  await expect(handle).toContainText(`@pruefer-testlaeufe-${tag}`);
  const warning = page.locator(".agent-warn").filter({ hasText: "/mcp__flowplan__" });
  await expect(warning).toContainText(`/mcp__flowplan__pruefer-testlaeufe-${tag}`);
  await expect(warning).toContainText(`@release-qa-${tag} bleibt 90 Tage`);

  // Too short: refused before saving.
  await name.fill("🤖");
  await expect(page.locator(".agent-setup p.agent-error[role=alert]")).toContainText("mindestens zwei Buchstaben a–z oder Ziffern");
  await expect(save).toBeDisabled();

  // Taken: the server refuses, nothing changes.
  await name.fill(`Taken ${tag}`);
  await save.click();
  await expect(page.locator(".agent-save-bar").getByRole("alert")).toContainText(`Ein anderer Agent heißt schon @taken-${tag}.`);

  // Saved: the header and the tree follow.
  await name.fill(`Prüfer (Testläufe) ${tag}`);
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "Gespeichert." })).toBeVisible();
  await expect(page.locator(".agent-head .agent-handle")).toHaveText(`@pruefer-testlaeufe-${tag}`);
  await expect(page.locator("aside.sidebar").getByRole("button", { name: `Prüfer (Testläufe) ${tag}`, exact: true })).toBeVisible();
  await expect(warning).toHaveCount(0);

  // Renaming the page in its title changes the handle too.
  const title = page.locator("textarea.page-title");
  await title.fill(`QA lead ${tag}`);
  await title.blur();
  await expect(page.locator(".agent-head .agent-handle")).toHaveText(`@qa-lead-${tag}`);
  await expect(handle).toContainText(`@qa-lead-${tag}`);
  // A taken name in the title is refused and the old name comes back.
  await title.fill(`Taken ${tag}`);
  await title.blur();
  await expect(page.getByText(`Ein anderer Agent heißt schon @taken-${tag}.`)).toBeVisible();
  await expect(title).toHaveValue(`QA lead ${tag}`);
  await expect(page.locator(".agent-head .agent-handle")).toHaveText(`@qa-lead-${tag}`);
  expect(errors).toEqual([]);
});

test("a message streams its steps and answer; a suggested record is applied; the run in Activity", async ({ page }) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { command, where } = await signIn(page);
  const defects = (await command({ action: "page.create", ...where, title: `Defects ${randomUUID().slice(0, 6)}`, kind: "database" })).id as string;
  const agent = (await command({ action: "agent.create", ...where, title: `Defect helper ${randomUUID().slice(0, 6)}` })).id as string;
  await command({ action: "agent.update", pageId: agent, description: "Drafts defects for failed cases." });
  await command({ action: "agent.activate", pageId: agent });
  const db = database();
  try {
    script.databaseId = defects;
    script.titleField = (JSON.parse((db.prepare("SELECT fields FROM databases WHERE page_id=?").get(defects) as { fields: string }).fields) as { name: string }[])[0].name;
  } finally {
    db.close();
  }
  script.slow = true;
  await open(page, `#page=${agent}`);
  await expect(page.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });

  await page.getByLabel("Nachricht").fill("Which cases failed in last night's run?");
  await page.getByRole("button", { name: "Senden" }).click();
  // The steps as they come, the answer while it is written, Stop meanwhile.
  await expect(page.getByRole("button", { name: "Stopp" })).toBeVisible();
  const answer = page.locator(".agent-answer").last();
  await expect(answer.locator(".agent-steps li").first()).toContainText("query_database");
  await expect(answer).toContainText("Two cases failed", { timeout: 15_000 });
  // At the end: the stored answer, the invented link without a link.
  await expect(page.getByRole("button", { name: "Senden" })).toBeVisible({ timeout: 20_000 });
  await expect(answer.getByRole("link", { name: "Defects" })).toBeVisible();
  await expect(answer.getByRole("link", { name: "Elsewhere" })).toHaveCount(0);
  await expect(answer).toContainText("Elsewhere");
  await answer.locator(".agent-steps summary").click();
  await expect(answer.locator(".agent-steps li")).toHaveCount(3);

  // Two suggestions; one picked and applied, the other discarded.
  const proposal = answer.locator(".agent-proposal");
  await expect(proposal).toContainText("warten auf dich");
  await expect(proposal.getByRole("checkbox")).toHaveCount(2);
  await proposal.getByRole("checkbox").nth(1).uncheck();
  await proposal.getByRole("button", { name: "1 Eintrag anlegen" }).click();
  await expect(proposal.locator(".agent-proposal-row.applied")).toHaveCount(1);
  await expect(proposal.getByRole("link", { name: "Eintrag öffnen" })).toBeVisible();
  await expect(proposal.getByRole("checkbox")).toHaveCount(1);
  await proposal.getByRole("checkbox").check();
  await proposal.getByRole("button", { name: "Verwerfen" }).click();
  await expect(proposal.locator(".agent-proposal-row.discarded")).toHaveCount(1);
  const check = database();
  try {
    const rows = check.prepare("SELECT cells FROM rows WHERE page_id=?").all(defects) as { cells: string }[];
    expect(rows.filter((r) => r.cells.includes("TC-12: 500 instead of 400"))).toHaveLength(1);
    expect(rows.filter((r) => r.cells.includes("TC-30"))).toHaveLength(0);
  } finally {
    check.close();
  }

  // The conversation is kept: after a reload it is there again.
  await page.reload();
  await expect(page.locator(".agent-answer").last()).toContainText("Two cases failed");
  await expect(page.locator(".agent-conversations")).toContainText("Which cases failed");

  // Activity: the totals and the run with its tool calls.
  await page.getByRole("tab", { name: /Aktivität/ }).click();
  await expect(page).toHaveURL(/tab=activity/);
  await expect(page.locator(".agent-stat").nth(1)).toContainText("1");
  await page.locator(".agent-run-link").first().click();
  const run = page.locator(".agent-run");
  await expect(run).toContainText("Which cases failed in last night's run?");
  await expect(run.locator(".agent-run-steps > li")).toHaveCount(3);
  await run.locator(".agent-run-steps > li").first().locator("summary").click();
  await expect(run.locator(".agent-run-steps > li").first().locator("pre").first()).toContainText(defects);
  script.slow = false;
  expect(errors).toEqual([]);
});

test("a schedule set in Setup: shown on the agent's header, kept after a reload, an invalid cron refused", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Setup is checked on the desktop.");
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { command, where } = await signIn(page);
  const agent = (await command({ action: "agent.create", ...where, title: `Morning summary ${randomUUID().slice(0, 6)}` })).id as string;
  await open(page, `#page=${agent}&tab=setup`);
  await page.getByRole("tab", { name: "Setup" }).click();
  const head = page.locator(".agent-head");
  await expect(head.locator(".agent-head-schedule")).toHaveCount(0);

  // Switch it on: weekdays at 07:30 in Berlin, with a task.
  await page.getByRole("switch", { name: "Nach Zeitplan" }).click();
  await page.getByLabel("Wiederholen").selectOption("weekdays");
  await page.getByLabel("Uhrzeit").fill("07:30");
  await page.getByLabel("Zeitzone").selectOption("Europe/Berlin");
  await page.getByLabel("Aufgabe", { exact: true }).fill("Summarize last night's run in Release 1.6 notes");
  await expect(page.locator(".agent-schedule")).toContainText("Werktags um 07:30 (Europe/Berlin)");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Gespeichert." })).toBeVisible();
  await expect(head.locator(".agent-head-schedule")).toContainText("Werktags um 07:30 (Europe/Berlin)");
  // A draft's schedule waits for the activation.
  await expect(head.locator(".agent-head-schedule")).toContainText("läuft erst, wenn er aktiv ist");
  const db = database();
  try {
    const triggers = JSON.parse((db.prepare("SELECT triggers FROM agents WHERE page_id=?").get(agent) as { triggers: string }).triggers);
    expect(triggers.schedule).toEqual({ cron: "30 7 * * 1-5", tz: "Europe/Berlin", task: "Summarize last night's run in Release 1.6 notes" });
  } finally {
    db.close();
  }

  // After a reload: the same in Setup and on the header; weekly on Fridays.
  await page.reload();
  await expect(page.getByRole("switch", { name: "Nach Zeitplan" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByLabel("Wiederholen")).toHaveValue("weekdays");
  await expect(page.getByLabel("Uhrzeit")).toHaveValue("07:30");
  await page.getByLabel("Wiederholen").selectOption("weekly");
  await page.getByLabel("Wochentag").selectOption("5");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(head.locator(".agent-head-schedule")).toContainText("Jeden Freitag um 07:30 (Europe/Berlin)");
  await head.getByRole("button", { name: "Aktivieren" }).click();
  await expect(head.getByText("Aktiv", { exact: true })).toBeVisible();
  await expect(head.locator(".agent-head-schedule")).not.toContainText("läuft erst");

  // A cron expression that is none: refused with the reason, nothing saved.
  await page.getByLabel("Wiederholen").selectOption("cron");
  await expect(page.getByLabel("Cron-Ausdruck")).toHaveValue("30 7 * * 5");
  await page.getByLabel("Cron-Ausdruck").fill("every morning");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.locator(".agent-error")).toContainText("kein gültiger Cron-Ausdruck");
  await page.getByLabel("Cron-Ausdruck").fill("*/30 8-17 * * 1-5");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(head.locator(".agent-head-schedule")).toContainText("Cron */30 8-17 * * 1-5 (Europe/Berlin)");

  // Switched off: gone from the header.
  await page.getByRole("switch", { name: "Nach Zeitplan" }).click();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(head.locator(".agent-head-schedule")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("mentions switched on in Setup: a page comment mentions the agent and its reply appears live", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Mentions are checked on the desktop.");
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { command, where } = await signIn(page);
  const suffix = randomUUID().slice(0, 6);
  const agent = (await command({ action: "agent.create", ...where, title: `Ship helper ${suffix}` })).id as string;
  const handle = `ship-helper-${suffix}`;
  const notes = (await command({ action: "page.create", ...where, title: `Release notes ${suffix}` })).id as string;
  await open(page, `#page=${agent}&tab=setup`);
  await page.getByRole("tab", { name: "Setup" }).click();
  const mentions = page.getByRole("switch", { name: "Erwähnungen in Kommentaren" });
  await expect(mentions).toHaveAttribute("aria-checked", "false");
  await mentions.click();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Gespeichert." })).toBeVisible();
  await page.locator(".agent-head").getByRole("button", { name: "Aktivieren" }).click();
  await expect(page.locator(".agent-head").getByText("Aktiv", { exact: true })).toBeVisible();

  script.reply = `Release 1.6 ships on Friday. Ask @${handle} again on Thursday.`;
  await open(page, `#page=${notes}`);
  await page.getByRole("button", { name: "Kommentare", exact: true }).click();
  const field = page.getByPlaceholder("Schreibe einen Kommentar …");
  await field.fill(`@${handle} when does Release 1.6 ship?`);
  await field.press("Control+Enter");
  await expect(page.getByText(`@${handle} antwortet gleich.`)).toBeVisible();
  // The reply arrives without a reload: the agent's name for the person,
  // the answer, the handle in it as plain text.
  const reply = page.locator(".comment-hub .comment").filter({ hasText: `Ship helper ${suffix} für` });
  await expect(reply).toBeVisible({ timeout: 30_000 });
  await expect(reply.locator(".agent-reply")).toContainText("Release 1.6 ships on Friday.");
  await expect(reply.locator(".agent-reply .comment-mention")).toHaveCount(0);
  const db = database();
  try {
    const row = db.prepare("SELECT body,agent_page_id FROM comments WHERE page_id=? AND agent_page_id IS NOT NULL").get(notes) as { body: string; agent_page_id: string };
    expect(row).toEqual({ body: "", agent_page_id: agent });
    expect((db.prepare("SELECT trigger FROM agent_runs WHERE page_id=?").get(agent) as { trigger: string }).trigger).toBe("mention");
    // The handle in the reply started nothing: one run only.
    expect((db.prepare("SELECT COUNT(*) n FROM agent_jobs WHERE page_id=?").get(agent) as { n: number }).n).toBe(1);
  } finally {
    db.close();
  }
  expect(errors).toEqual([]);
});

test("Ask AI: an agent picked on a page of its context answers, and the conversation is on its Chat tab", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Ask AI with agents is checked on the desktop.");
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { command, where } = await signIn(page);
  const suffix = randomUUID().slice(0, 6);
  const plan = (await command({ action: "page.create", ...where, title: `Complaints test plan ${suffix}` })).id as string;
  // Its own space: agents of earlier tests (context: their whole space) do not work there.
  const elsewhere = (await command({ action: "space.create", workspaceId: where.workspaceId, name: `Elsewhere ${suffix}`, private: true })).id as string;
  const other = (await command({ action: "page.create", workspaceId: where.workspaceId, spaceId: elsewhere, title: `Marketing ${suffix}` })).id as string;
  const name = `Release QA ${suffix}`;
  const agent = (await command({ action: "agent.create", ...where, title: name })).id as string;
  await command({ action: "agent.update", pageId: agent, context: { mode: "pages", pageIds: [plan], spaceIds: [] } });
  await command({ action: "agent.activate", pageId: agent });
  script.reply = "TC-19 is blocked by DEF-209.";

  // Outside the agent's context: Ask AI offers no agent, and says why.
  await open(page, `#page=${other}`);
  await page.locator(".main-nav").getByRole("button", { name: "KI fragen" }).click();
  const panel = page.getByRole("complementary", { name: "KI fragen" });
  await expect(panel.getByRole("textbox", { name: "Deine Frage" })).toBeVisible();
  await expect(panel.getByRole("combobox", { name: "Wer antwortet?" })).toHaveCount(0);
  // Task 10.2: the workspace has an agent, so the panel says why none is offered here.
  await expect(panel.getByRole("note", { name: "Wer antwortet?" })).toContainText("Auf dieser Seite arbeitet kein Agent");

  await open(page, `#page=${plan}`);
  const picker = panel.getByRole("combobox", { name: "Wer antwortet?" });
  await expect(picker).toBeVisible();
  await expect(panel.getByRole("note", { name: "Wer antwortet?" })).toHaveCount(0);
  await picker.selectOption({ label: name });
  // With an agent: no scope picker, the note says where the conversation goes.
  await expect(panel.getByRole("combobox", { name: "Wo soll gesucht werden?" })).toHaveCount(0);
  await expect(panel.getByText("im Chat des Agenten gespeichert")).toBeVisible();
  const field = panel.getByRole("textbox", { name: "Deine Frage" });
  await field.fill("Which cases are blocked?");
  await field.press("Enter");
  await expect(panel.locator(".ai-ask-answer").last()).toContainText("TC-19 is blocked by DEF-209.", { timeout: 30_000 });
  await expect(panel.locator(".ai-ask-agent-name").last()).toContainText(name);
  const db = database();
  try {
    expect((db.prepare("SELECT trigger FROM agent_runs WHERE page_id=?").get(agent) as { trigger: string }).trigger).toBe("ask");
  } finally {
    db.close();
  }
  // The conversation on the agent's Chat tab.
  await panel.getByRole("button", { name: "Im Chat des Agenten öffnen" }).last().click();
  const chat = page.locator(".agent-page");
  await expect(chat.getByText("Which cases are blocked?").first()).toBeVisible({ timeout: 15_000 });
  await expect(chat.getByText("TC-19 is blocked by DEF-209.").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("a member outside the access list: Setup read only, the chat box disabled with who may use it", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { command, where, boot } = await signIn(page);
  const agent = (await command({ action: "agent.create", ...where, title: `QA only ${randomUUID().slice(0, 6)}` })).id as string;
  await command({ action: "agent.update", pageId: agent, access: { mode: "selected", keys: [`user:${boot.user.id}`] } });
  await command({ action: "agent.activate", pageId: agent });
  // A member of the workspace who may read the page (a viewer), not in the list.
  const uid = randomUUID();
  const token = randomBytes(24).toString("hex");
  const db = database();
  try {
    db.prepare("INSERT INTO users(id,subject,name,email,email_verified,onboarded_at) VALUES(?,?,?,?,1,?)").run(uid, `local:${uid}`, "Mia Member", `${uid.slice(0, 8)}@example.test`, Date.now());
    db.prepare("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)").run(where.workspaceId, uid, "viewer");
    db.prepare("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)").run(createHash("sha256").update(token).digest("hex"), uid, "[]", Date.now() + 600_000);
  } finally {
    db.close();
  }
  const context = await browser.newContext({ storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: "flowplan-offline-offer", value: "never" }] }] } });
  await context.addCookies([{ name: "flowplan_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
  const other = await context.newPage();
  try {
    await open(other, `#page=${agent}`);
    await expect(other.getByLabel("Nachricht")).toBeDisabled();
    await expect(other.locator(".agent-chat")).toContainText(`Diesen Agenten dürfen nur diese Personen und Gruppen nutzen: ${boot.user.name}.`);
    await other.getByRole("tab", { name: "Setup" }).click();
    await expect(other.getByLabel("Name", { exact: true })).toBeDisabled();
    await expect(other.getByRole("button", { name: "Speichern", exact: true })).toHaveCount(0);
    await expect(other.getByRole("tab", { name: /Aktivität/ })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
