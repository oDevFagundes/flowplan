import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { keepInstanceAi } from "./instance-ai";
import { startFakeRuntime } from "../helpers/fake-agents-runtime";

// The "@" list of page and record comments (openspec add-comment-mention-list
// task 2.3, components/mention-field.tsx) against the fake personal-agents of
// agents.spec.ts: "@" in a page comment shows Agents and People; "@rel"
// narrows; an agent with mentions off is absent; ↓ + Enter and a click pick;
// Esc keeps the text; three agents leave only people; the posted comment
// notifies the picked person and the agent replies in the thread; a record
// comment offers only people who may read the record.

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const dataDir = process.env.FLOWPLAN_DATA_DIR!;
const runtimeFile = join(dataDir, "e2e-agents.json");

keepInstanceAi();
test.describe.configure({ mode: "serial" });

let fake: Awaited<ReturnType<typeof startFakeRuntime>>;
const REPLY = "Release 1.6 is ready for QA on Friday.";

test.beforeAll(async () => {
  fake = await startFakeRuntime({
    script: async (ctx) => {
      await new Promise((r) => setTimeout(r, 500));
      ctx.emit({ type: "text", text: REPLY });
    },
  });
  writeFileSync(runtimeFile, JSON.stringify({ url: fake.url, token: fake.token }));
});
test.afterAll(async () => {
  rmSync(runtimeFile, { force: true });
  await fake?.close();
});

function database() {
  const db = new DatabaseSync(join(dataDir, "flowplan.sqlite"));
  db.exec("PRAGMA busy_timeout=5000;");
  return db;
}
async function signIn(page: Page) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const command = async (data: Record<string, unknown>) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await command({ action: "admin.ai", settings: { enabled: true, guests: true, semanticSearch: false, provider: { kind: "ollama", baseUrl: "http://127.0.0.1:9", model: "chat", embeddingModel: "embed" } } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  return { command, boot, where: { workspaceId: boot.workspace.id as string, spaceId: boot.spaces[0].id as string } };
}
async function open(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  const welcome = page.getByRole("dialog", { name: "Willkommen bei Flowplan" });
  await welcome.waitFor({ timeout: 3000 }).then(() => page.keyboard.press("Escape"), () => {});
}
// A member of the demo workspace (no session: only named in the list).
function member(workspaceId: string, name: string, role: "viewer" | "editor") {
  const uid = randomUUID();
  const db = database();
  try {
    db.prepare("INSERT INTO users(id,subject,name,email,email_verified,onboarded_at) VALUES(?,?,?,?,1,?)").run(uid, `local:${uid}`, name, `${uid.slice(0, 8)}@example.test`, Date.now());
    db.prepare("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)").run(workspaceId, uid, role);
  } finally {
    db.close();
  }
  return uid;
}
async function agent(command: (data: Record<string, unknown>) => Promise<{ id: string }>, where: Record<string, string>, title: string, mention = true) {
  const id = (await command({ action: "agent.create", ...where, title })).id;
  if (mention) await command({ action: "agent.update", pageId: id, triggers: { mention: true } });
  await command({ action: "agent.activate", pageId: id });
  return { id, handle: title.toLowerCase().replace(/ /g, "-") };
}

test("page comments: the @ list shows Agents and People, narrows, picks by key and click, and the picks notify and start the agent", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The mention list is checked on the desktop.");
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { command, where } = await signIn(page);
  const tag = randomUUID().slice(0, 6);
  const ana = member(where.workspaceId, `Ana Ribeiro ${tag}`, "editor");
  member(where.workspaceId, `Jonas Weber ${tag}`, "viewer");
  const release = await agent(command, where, `Release QA assistant ${tag}`);
  const silent = await agent(command, where, `Silent helper ${tag}`, false);
  const writer = await agent(command, where, `Writer ${tag}`);
  const planner = await agent(command, where, `Planner ${tag}`);
  const notes = (await command({ action: "page.create", ...where, title: `Release notes ${tag}` })).id as string;

  await open(page, `#page=${notes}`);
  await page.getByRole("button", { name: "Kommentare", exact: true }).click();
  const field = page.getByPlaceholder("Schreibe einen Kommentar …");
  const list = page.getByRole("listbox", { name: "Erwähnen" });

  // "@" opens Agents first, then People.
  await field.click();
  await field.pressSequentially("Can @");
  await expect(list).toBeVisible();
  await expect(field).toHaveAttribute("aria-expanded", "true");
  await expect(list.locator(".mention-group")).toHaveText(["Agenten", "Personen"]);

  // Narrowing by name or handle; the agent with mentions off is never there.
  await field.pressSequentially(`rel`);
  await expect(list.getByRole("option", { name: new RegExp(`Release QA assistant ${tag}`) })).toBeVisible();
  await field.fill("");
  await field.pressSequentially(`@${tag}`);
  await expect(list.getByRole("option", { name: new RegExp(`Ana Ribeiro ${tag}`) })).toBeVisible();
  await expect(list.getByRole("option", { name: new RegExp(`Writer ${tag}`) })).toBeVisible();
  await expect(list.getByRole("option", { name: new RegExp(`Silent helper ${tag}`) })).toHaveCount(0);
  await field.pressSequentially("x");
  await expect(list.getByRole("option", { name: new RegExp(`@${silent.handle}`) })).toHaveCount(0);

  // Esc closes only the list; the text stays, the panel stays open.
  await field.press("Escape");
  await expect(list).toBeHidden();
  await expect(field).toHaveValue(`@${tag}x`);
  await expect(field).toBeVisible();

  // ↓ + Enter picks a person and does not post.
  await field.fill("");
  await field.pressSequentially(`Hi @Ana Ribeiro ${tag.slice(0, 3)}`);
  await expect(list.getByRole("option")).toHaveCount(1);
  await field.press("ArrowDown");
  await field.press("Enter");
  await expect(field).toHaveValue(`Hi @Ana Ribeiro ${tag} `);
  await expect(list).toBeHidden();
  await expect(page.locator(".comment-hub .comment").filter({ hasText: "Hi @Ana" })).toHaveCount(0);

  // A click picks an agent: its handle.
  await field.pressSequentially("and @rel");
  await list.getByRole("option", { name: new RegExp(`Release QA assistant ${tag}`) }).click();
  await expect(field).toHaveValue(`Hi @Ana Ribeiro ${tag} and @${release.handle} `);

  // An agent already mentioned is not offered again.
  await field.pressSequentially(`@${tag}`);
  await expect(list.getByRole("option", { name: new RegExp(`Writer ${tag}`) })).toBeVisible();
  await expect(list.getByRole("option", { name: new RegExp(`Release QA assistant ${tag}`) })).toHaveCount(0);
  await field.press("Escape");

  // Three agents mentioned: only people.
  const draft = await field.inputValue();
  await field.fill(`@${release.handle} @${writer.handle} @${planner.handle} `);
  await field.pressSequentially(`@${tag}`);
  await expect(list.getByRole("option", { name: new RegExp(`Ana Ribeiro ${tag}`) })).toBeVisible();
  await expect(list.locator(".mention-group")).toHaveText(["Personen"]);
  await field.press("Escape");

  // Post the comment with the picked person and agent.
  await field.fill(`${draft.replace(new RegExp(`@${tag}$`), "")}when does Release 1.6 ship?`);
  await field.press("Control+Enter");
  await expect(page.getByText(`@${release.handle} antwortet gleich.`)).toBeVisible();
  const reply = page.locator(".comment-hub .comment").filter({ hasText: `Release QA assistant ${tag}` }).filter({ has: page.locator(".agent-reply") });
  await expect(reply).toBeVisible({ timeout: 30_000 });
  await expect(reply.locator(".agent-reply")).toContainText(REPLY);
  const db = database();
  try {
    const mentions = db.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND page_id=? AND kind='mention'").get(ana, notes) as { n: number };
    expect(mentions.n).toBe(1);
    expect((db.prepare("SELECT COUNT(*) n FROM agent_jobs WHERE page_id=?").get(release.id) as { n: number }).n).toBe(1);
  } finally {
    db.close();
  }
  expect(errors).toEqual([]);
});

test("record comments: the @ list offers only people who may read the record", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The mention list is checked on the desktop.");
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { command, where } = await signIn(page);
  const tag = randomUUID().slice(0, 6);
  const ana = member(where.workspaceId, `Ana Ribeiro ${tag}`, "editor");
  member(where.workspaceId, `Jonas Weber ${tag}`, "viewer");
  const tickets = (await command({ action: "page.create", ...where, title: `Tickets ${tag}`, kind: "database" })).id as string;
  const row = await command({ action: "row.create", pageId: tickets, cells: { title: `Private ${tag}` } });
  await command({ action: "row.access", pageId: tickets, rowId: row.id, access: "private", grants: [{ userId: ana, role: "viewer" }] });

  await open(page, `#page=${tickets}&row=${row.id}`);
  const field = page.getByRole("combobox", { name: "Kommentar schreiben …" }).first();
  await field.click();
  await field.pressSequentially(`@${tag}`);
  const list = page.getByRole("listbox", { name: "Erwähnen" });
  await expect(list.getByRole("option", { name: new RegExp(`Ana Ribeiro ${tag}`) })).toBeVisible();
  await expect(list.getByRole("option", { name: new RegExp(`Jonas Weber ${tag}`) })).toHaveCount(0);
  await field.press("Enter");
  await expect(field).toHaveValue(`@Ana Ribeiro ${tag} `);
  // With the list closed, Enter posts.
  await field.pressSequentially("please check");
  await field.press("Enter");
  await expect(field).toHaveValue("");
  await expect.poll(() => {
    const db = database();
    try {
      return (db.prepare("SELECT COUNT(*) n FROM notifications WHERE user_id=? AND row_id=? AND kind='mention'").get(ana, row.id) as { n: number }).n;
    } finally {
      db.close();
    }
  }).toBe(1);
  expect(errors).toEqual([]);
});
