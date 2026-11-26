import { test, expect } from "@playwright/test";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

// Settings → Skills (components/settings/user/skills.tsx): an owner creates
// a skill with an argument, sees the test preview, saves it active and
// finds it in the list with its slash command; a member of the workspace
// sees it read-only.
test("Skills: create, test, list and the member's read-only view", async ({ browser }) => {
  test.skip(!process.env.FLOWPLAN_DATA_DIR, "FLOWPLAN_DATA_DIR of the test server is required.");
  test.setTimeout(120_000);
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  const db = new DatabaseSync(join(process.env.FLOWPLAN_DATA_DIR!, "flowplan.sqlite"));
  db.exec("PRAGMA busy_timeout=5000;");
  const stamp = Date.now();
  const account = (name: string) => {
    const uid = randomUUID(),
      token = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO users(id,subject,name,email,onboarded_at,settings_level) VALUES(?,?,?,?,?,?)").run(uid, `skills:${uid}`, name, `${uid}@example.test`, Date.now(), "normal");
    db.prepare("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)").run(createHash("sha256").update(token).digest("hex"), uid, "[]", Date.now() + 600000);
    return { uid, token };
  };
  const owner = account(`Olga ${stamp}`),
    member = account(`Max ${stamp}`);
  const errors: string[] = [];
  const open = async (token: string) => {
    const context = await browser.newContext({ locale: "en-GB" });
    await context.addCookies([{ name: "flowplan_session", value: token, url: origin, httpOnly: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    return page;
  };

  const page = await open(owner.token);
  await page.goto(`${origin}/`);
  const boot = (await (await page.request.get(`${origin}/api/bootstrap`)).json()) as { workspace: { id: string } };
  db.prepare("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)").run(boot.workspace.id, member.uid, "editor");

  // A full load with the hash: a hash change right after the first load
  // can come before the app listens for it.
  await page.goto(`${origin}/#settings/skills`);
  await page.reload();
  await expect(page.getByText("No skills yet")).toBeVisible();
  await page.getByRole("link", { name: "Create skill" }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("review-change");
  await expect(page.getByText("/mcp__flowplan__review-change")).toBeVisible();
  await page.getByLabel("Title").fill("Review a change");
  await page.getByLabel("Description", { exact: true }).fill("Use when reviewing a change.");
  // The example's required argument "change": the preview waits for it.
  await expect(page.getByText("Missing: change")).toBeVisible();
  await page.locator("#skill-sample-change").fill("PR 7");
  await expect(page.locator("#test pre")).toContainText("Change: PR 7");
  await page.getByRole("switch", { name: "Active" }).click();
  await page.getByRole("button", { name: "Create skill" }).click();

  await expect(page).toHaveURL(/#settings\/skills\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Versions" })).toBeVisible();
  await page.getByRole("link", { name: "All skills" }).click();
  await expect(page.getByRole("link", { name: "Review a change" })).toBeVisible();
  await expect(page.getByText("Active", { exact: true })).toBeVisible();

  const other = await open(member.token);
  await other.goto(`${origin}/#settings/skills`);
  await expect(other.getByRole("link", { name: "Review a change" })).toBeVisible();
  await expect(other.getByRole("link", { name: "Create skill" })).toHaveCount(0);
  await other.getByRole("link", { name: "View skill review-change" }).click();
  await expect(other.getByText("Change: {{change}}")).toBeVisible();
  expect(errors).toEqual([]);
});

// A skill an AI client saved through MCP (save_skill with an API token) is a
// draft with a review notice; the owner activates it in the browser and only
// then does it reach AI clients as a prompt.
test("Skills: a draft from MCP is reviewed and activated in the browser", async ({ browser }) => {
  test.skip(!process.env.FLOWPLAN_DATA_DIR, "FLOWPLAN_DATA_DIR of the test server is required.");
  test.setTimeout(120_000);
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  const db = new DatabaseSync(join(process.env.FLOWPLAN_DATA_DIR!, "flowplan.sqlite"));
  db.exec("PRAGMA busy_timeout=5000;");
  const uid = randomUUID(),
    session = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO users(id,subject,name,email,onboarded_at,settings_level) VALUES(?,?,?,?,?,?)").run(uid, `skills:${uid}`, `Ola ${Date.now()}`, `${uid}@example.test`, Date.now(), "normal");
  db.prepare("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)").run(createHash("sha256").update(session).digest("hex"), uid, "[]", Date.now() + 600000);
  const context = await browser.newContext({ locale: "en-GB" });
  await context.addCookies([{ name: "flowplan_session", value: session, url: origin, httpOnly: true, sameSite: "Lax" }]);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${origin}/`);
  const boot = (await (await page.request.get(`${origin}/api/bootstrap`)).json()) as { workspace: { id: string } };
  const made = await page.request.post(`${origin}/api/command`, { headers: { origin }, data: { action: "token.create", name: "MCP", scope: "write" } });
  expect(made.ok(), await made.text()).toBe(true);
  const { token } = (await made.json()) as { token: string };
  let seq = 0;
  const mcp = async (method: string, params: Record<string, unknown> = {}) => {
    const answer = await page.request.post(`${origin}/api/mcp`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: ++seq, method, params },
    });
    expect(answer.ok(), await answer.text()).toBe(true);
    return (await answer.json()) as { result: Record<string, unknown> };
  };
  const prompts = async () => ((await mcp("prompts/list")).result.prompts as { name: string }[]).map((p) => p.name);
  const saved = await mcp("tools/call", {
    name: "save_skill",
    arguments: { name: "ai-written", title: "Written by an AI", description: "Use for tests.", body: "Do the thing.", workspaceIds: [boot.workspace.id] },
  });
  const skill = JSON.parse((saved.result.content as { text: string }[])[0].text) as { id: string; status: string };
  expect(skill.status).toBe("draft");
  expect(await prompts()).not.toContain("ai-written");

  await page.goto(`${origin}/#settings/skills/${skill.id}`);
  await page.reload();
  await expect(page.getByText("An AI assistant or API client wrote this version. Check it before activating.")).toBeVisible();
  await expect(page.getByText(/via API token/)).toBeVisible();
  await page.getByRole("switch", { name: "Active" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("An AI assistant or API client wrote this version. Check it before activating.")).toHaveCount(0);
  await expect.poll(prompts).toContain("ai-written");
  expect(errors).toEqual([]);
});
