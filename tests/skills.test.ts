// Skills (lib/skills.ts): who may write them, who gets them as MCP prompts
// and tools, how arguments are filled in, versions and the feature switch.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-skills-"));
process.env.APP_URL = "https://flowplan.example.test";
const { run, one, id } = await import("../lib/db");
const { createWorkspace } = await import("../lib/seed");
const { identityFromToken } = await import("../lib/auth");
const { command } = await import("../lib/api");
const { identityFromApiToken } = await import("../lib/api-tokens");
const { handleMcpMessage } = await import("../lib/mcp");
const { skillSettings, usableSkills } = await import("../lib/skills");
const { fillSkill, missingArguments } = await import("../lib/skill-render");
import type { Identity } from "../lib/types";

async function person(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name.toLowerCase()}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, "[]", Date.now() + 3600_000);
  return (await identityFromToken(token))!;
}
async function readToken(user: Identity) {
  const { token } = (await command(user, { action: "token.create", name: "MCP", scope: "read" })) as { token: string };
  return (await identityFromApiToken(`Bearer ${token}`))!;
}
async function writeToken(user: Identity) {
  const { token } = (await command(user, { action: "token.create", name: "MCP", scope: "write" })) as { token: string };
  return (await identityFromApiToken(`Bearer ${token}`))!;
}
let seq = 0;
async function rpc(user: Identity, method: string, params: Record<string, unknown> = {}) {
  return (await handleMcpMessage(user, { jsonrpc: "2.0", id: ++seq, method, params })) as {
    result?: Record<string, unknown>;
    error?: { code: number; message: string };
  };
}
const promptNames = async (user: Identity) => ((await rpc(user, "prompts/list")).result!.prompts as { name: string }[]).map((p) => p.name);
const save = (user: Identity, input: Record<string, unknown>) => command(user, { action: "skill.save", ...input }) as Promise<{ id: string; version: number }>;

const ana = await person("Ana"),
  ben = await person("Ben"),
  cleo = await person("Cleo"),
  dan = await person("Dan");
const team = await createWorkspace(ana.id, "Team");
const other = await createWorkspace(dan.id, "Other");
await run("INSERT INTO members VALUES(?,?,?)", team, ben.id, "editor");
await run("INSERT INTO members VALUES(?,?,?)", team, cleo.id, "viewer");
await run("INSERT INTO members VALUES(?,?,?)", other, ana.id, "editor");
const reviewers = id();
await run("INSERT INTO groups(id,workspace_id,name) VALUES(?,?,?)", reviewers, team, "Reviewers");
await run("INSERT INTO group_members(group_id,user_id) VALUES(?,?)", reviewers, ben.id);

const review = {
  name: "review-change",
  title: "Review a change",
  description: "Use when reviewing a change.",
  body: "Review {{change}} for {{audience}}.\nAll: $ARGUMENTS\nKeep {{unknown}}.",
  arguments: [
    { name: "change", description: "The change", required: true },
    { name: "audience", description: "", required: false },
  ],
  status: "active",
  workspaceIds: [team],
};

test("filling in arguments: placeholders, $ARGUMENTS, unknown ones stay, required ones are reported", () => {
  const args = review.arguments;
  assert.equal(fillSkill(review.body, args, { change: "PR 7", audience: "ops" }), "Review PR 7 for ops.\nAll: PR 7 ops\nKeep {{unknown}}.");
  assert.equal(fillSkill("{{ change }}", args, { change: "x" }), "x");
  assert.deepEqual(missingArguments(args, { audience: "ops" }), ["change"]);
  assert.deepEqual(missingArguments(args, { change: "  " }), ["change"]);
});

test("only owners offer skills, in workspaces they own; names and arguments are checked", async () => {
  await assert.rejects(save(ben, review), /Eigentümer/);
  await assert.rejects(save(ana, { ...review, workspaceIds: [other] }), /Eigentümer/);
  await assert.rejects(save(ana, { ...review, name: "Review Change" }), /Kleinbuchstaben/);
  await assert.rejects(save(ana, { ...review, arguments: [{ name: "a" }, { name: "a" }] }), /zweimal/);
  await assert.rejects(save(ana, { ...review, workspaceIds: [] }), /mindestens einen/);
  // A group or person from outside the chosen workspaces is refused.
  await assert.rejects(save(ana, { ...review, access: [`user:${dan.id}`] }), /keinem der gewählten/);
});

test("everyone in the workspace gets an active skill as an MCP prompt and through get_skill", async () => {
  const { id: skillId, version } = await save(ana, review);
  assert.equal(version, 1);
  await assert.rejects(save(ana, review), /gibt es in diesem Arbeitsbereich schon/);
  const benRead = await readToken(ben);
  assert.ok((await promptNames(benRead)).includes("review-change"));
  assert.ok((await promptNames(benRead)).includes("plan_my_day"), "the built-in prompts stay");
  const got = await rpc(benRead, "prompts/get", { name: "review-change", arguments: { change: "PR 7" } });
  const message = (got.result!.messages as { content: { text: string } }[])[0].content.text;
  assert.equal(message, "Review PR 7 for .\nAll: PR 7\nKeep {{unknown}}.");
  assert.match((await rpc(benRead, "prompts/get", { name: "review-change", arguments: {} })).error!.message, /change/);
  // The tools, for assistants that pick a skill themselves.
  const listed = await rpc(benRead, "tools/call", { name: "list_skills", arguments: {} });
  assert.match((listed.result!.content as { text: string }[])[0].text, /review-change/);
  const loaded = await rpc(benRead, "tools/call", { name: "get_skill", arguments: { name: "review-change", arguments: { change: "PR 9" } } });
  assert.match((loaded.result!.content as { text: string }[])[0].text, /Review PR 9/);
  assert.equal(Number((await one<{ uses: number }>("SELECT uses FROM skills WHERE id=?", skillId))!.uses), 2);
  // Dan is in no workspace that offers it.
  assert.ok(!(await promptNames(await readToken(dan))).includes("review-change"));
});

test("drafts reach nobody; an access list limits a skill to people and groups", async () => {
  await save(ana, { ...review, name: "draft-one", status: "draft" });
  assert.ok(!(await usableSkills(ben)).some((s) => s.name === "draft-one"));
  await save(ana, { ...review, name: "reviewers-only", access: [reviewers] });
  await save(ana, { ...review, name: "cleo-only", access: [`user:${cleo.id}`] });
  const benNames = (await usableSkills(ben)).map((s) => s.name);
  const cleoNames = (await usableSkills(cleo)).map((s) => s.name);
  assert.ok(benNames.includes("reviewers-only") && !benNames.includes("cleo-only"));
  assert.ok(cleoNames.includes("cleo-only") && !cleoNames.includes("reviewers-only"));
  // The settings: members see only what they may use, owners everything.
  const benView = await skillSettings(ben, team);
  assert.equal(benView.owner, false);
  assert.ok(!benView.skills.some((s) => s.name === "cleo-only" || s.name === "draft-one"));
  assert.ok(benView.skills.every((s) => !s.manage && !s.access.length && !s.versions.length));
  const anaView = await skillSettings(ana, team);
  assert.ok(anaView.skills.some((s) => s.name === "draft-one") && anaView.skills.every((s) => s.manage));
});

test("guests get no skills", async () => {
  const gus = await person("Gus");
  await run("INSERT INTO members VALUES(?,?,?)", team, gus.id, "viewer");
  await run("INSERT INTO workspace_guests(workspace_id,user_id) VALUES(?,?)", team, gus.id);
  assert.deepEqual(await usableSkills(gus), []);
});

test("a skill in two workspaces is changed only by owners of both; equal names get a suffix", async () => {
  // Dan makes Ana an owner of Other: now she may offer one skill in both.
  await run("UPDATE members SET role='owner' WHERE workspace_id=? AND user_id=?", other, ana.id);
  const shared = await save(ana, { ...review, name: "shared", workspaceIds: [team, other] });
  await run("UPDATE members SET role='editor' WHERE workspace_id=? AND user_id=?", other, ana.id);
  await assert.rejects(save(ana, { ...review, id: shared.id, name: "shared", workspaceIds: [team, other] }), /Eigentümer/);
  await assert.rejects(command(ana, { action: "skill.delete", id: shared.id }), /Eigentümer aller/);
  // Dan has a "review-change" of his own in Other; Ana sees both.
  await save(dan, { ...review, workspaceIds: [other] });
  const names = await promptNames(await readToken(ana));
  assert.ok(names.includes("review-change") && names.includes("review-change-other"), names.join(", "));
});

test("versions: every save keeps one, restoring saves it again", async () => {
  const { id: skillId } = await save(ana, { ...review, name: "versioned", body: "First" });
  await save(ana, { ...review, id: skillId, name: "versioned", body: "Second" });
  const restored = (await command(ana, { action: "skill.restore", id: skillId, version: 1 })) as { version: number };
  assert.equal(restored.version, 3);
  assert.equal((await one<{ body: string }>("SELECT body FROM skills WHERE id=?", skillId))!.body, "First");
  assert.ok(await one("SELECT 1 FROM audit WHERE action='skill.update' AND resource_id=?", skillId));
  await command(ana, { action: "skill.delete", id: skillId });
  assert.equal(await one("SELECT 1 FROM skill_versions WHERE skill_id=?", skillId), undefined);
});

test("an API token saves drafts only; an owner activates in the browser", async () => {
  const anaWrite = await writeToken(ana);
  // Asked for active, saved as a draft that reaches nobody.
  const made = (await save(anaWrite, { ...review, name: "by-ai", status: "active" })) as { id: string; version: number; status: string };
  assert.equal(made.status, "draft");
  assert.equal((await one<{ status: string }>("SELECT status FROM skills WHERE id=?", made.id))!.status, "draft");
  assert.ok(!(await usableSkills(ben)).some((s) => s.name === "by-ai"));
  const created = await one<{ detail: string }>("SELECT detail FROM audit WHERE action='skill.create' AND resource_id=?", made.id);
  assert.match(created!.detail, /draft, via API token/);
  // The owner activates it with a browser session: now it reaches people.
  const live = await save(ana, { ...review, id: made.id, name: "by-ai", status: "active" });
  assert.equal(live.version, 2);
  assert.ok((await usableSkills(ben)).some((s) => s.name === "by-ai"));
  // A token change to an active skill takes it offline until reviewed.
  await save(anaWrite, { ...review, id: made.id, name: "by-ai", body: "Changed by an AI", status: "active" });
  assert.equal((await one<{ status: string }>("SELECT status FROM skills WHERE id=?", made.id))!.status, "draft");
  assert.ok(!(await usableSkills(ben)).some((s) => s.name === "by-ai"));
  assert.ok(await one("SELECT 1 FROM audit WHERE action='skill.update' AND resource_id=? AND detail=?", made.id, "by-ai v3 (draft, via API token)"));
  // Restoring the active version with a token also gives a draft.
  const restored = (await command(anaWrite, { action: "skill.restore", id: made.id, version: 2 })) as { status: string };
  assert.equal(restored.status, "draft");
  // The settings show each version's source, newest first.
  const entry = (await skillSettings(ana, team)).skills.find((s) => s.id === made.id)!;
  assert.deepEqual(
    entry.versions.map((v) => [v.number, v.source]),
    [
      [4, "token"],
      [3, "token"],
      [2, "browser"],
      [1, "token"],
    ],
  );
});

test("read tokens cannot change skills", async () => {
  await assert.rejects(save(await readToken(ana), { ...review, name: "by-token" }), /nur lesen/);
});

test("switched off for the instance: no skill prompts, tools or commands", async () => {
  const admin = { ...(await person("Admin")), isAdmin: true } as Identity;
  await command(admin, { action: "admin.settings", settings: { modulesOff: ["skills"] } });
  const benRead = await readToken(ben);
  assert.ok(!(await promptNames(benRead)).includes("review-change"));
  const listed = await rpc(benRead, "tools/list");
  assert.ok(!(listed.result!.tools as { name: string }[]).some((t) => t.name === "get_skill"));
  await assert.rejects(save(ana, { ...review, name: "while-off" }), /ausgeschaltet/);
  await command(admin, { action: "admin.settings", settings: { modulesOff: [] } });
  assert.ok((await promptNames(benRead)).includes("review-change"));
});
