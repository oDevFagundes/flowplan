// Test results tokens (openspec test-plans-automation, design §11): a
// token for a CI secret that can do one thing – send test results to one
// test plan (POST /api/test-runs/import, lib/test-import.ts). They live in
// a table of their own and start with "fpr_", so the general token lookup
// (lib/api-tokens.ts, "fp_…") never knows them: every other route, the API
// commands and MCP answer as without a token. Only a hash is stored, the
// token is shown once. A token acts as the person who made it, and stops
// working when that person can no longer edit the plan, the plan is in the
// trash or gone (the row goes with the page), or it expired.
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { all, id, lockFor, one, run } from "./db";
import { HttpError } from "./auth";
import { requirePage } from "./permissions";
import { requireModule } from "./instance-modules";
import { securityEvent } from "./security-events";
import { TEST_PLAN_FIELDS } from "./database-setup";
import type { Field, Identity, Page, User } from "./types";

export const TEST_RESULT_TOKEN_DAYS = { default: 90, max: 365 } as const;
const MAX_TOKENS = 20;
const TOKEN = /^Bearer\s+(fpr_[A-Za-z0-9_-]{20,80})$/;
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// A page is a test plan when it is a database with the plan's Last result.
export async function requireTestPlan(user: Identity, pageId: string, edit = true): Promise<Page> {
  const page = await requirePage(user, pageId, edit);
  const db = page.kind === "database" ? await one<{ fields: string }>("SELECT fields FROM databases WHERE page_id=?", page.id) : null;
  if (!db || !(JSON.parse(db.fields) as Field[]).some((f) => f.id === TEST_PLAN_FIELDS.lastResult))
    throw new HttpError(400, "Diese Seite ist kein Testplan.");
  return page;
}

export async function createTestResultToken(user: Identity, input: unknown) {
  if (user.demo) throw new HttpError(403, "In der Demo nicht verfügbar.");
  if (user.apiScope) throw new HttpError(403, "API-Tokens können keine weiteren Tokens anlegen.");
  const b = z
    .object({
      name: z.string().trim().min(1).max(80),
      pageId: z.string().uuid(),
      days: z.number().int().min(1).max(TEST_RESULT_TOKEN_DAYS.max).optional(),
    })
    .parse(input);
  await requireModule("testplans");
  const page = await requireTestPlan(user, b.pageId);
  await lockFor(`test-result-tokens:${user.id}`);
  const count = Number((await one<{ n: number }>("SELECT COUNT(*) n FROM test_result_tokens WHERE user_id=?", user.id))?.n || 0);
  if (count >= MAX_TOKENS) throw new HttpError(409, `Höchstens ${MAX_TOKENS} Tokens für Testergebnisse pro Person.`);
  const token = `fpr_${randomBytes(30).toString("base64url")}`;
  const tokenId = id();
  const expires = Date.now() + (b.days ?? TEST_RESULT_TOKEN_DAYS.default) * 86400_000;
  await run(
    "INSERT INTO test_result_tokens(id,user_id,page_id,name,token_hash,prefix,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)",
    tokenId,
    user.id,
    page.id,
    b.name,
    hashToken(token),
    token.slice(0, 11),
    Date.now(),
    expires,
  );
  securityEvent("account.token_created", { actorId: user.id, detail: `testresults ${page.id} ${token.slice(0, 11)} ${b.name}` });
  return { id: tokenId, token, expiresAt: expires };
}

// For the token list in Settings → API, next to the other tokens.
export async function listTestResultTokens(user: Identity) {
  return (await all<{ id: string; name: string; prefix: string; created_at: number; last_used_at: number | null; expires_at: number; page_id: string; page_title: string | null }>(
    "SELECT t.id,t.name,t.prefix,t.created_at,t.last_used_at,t.expires_at,t.page_id,p.title page_title FROM test_result_tokens t LEFT JOIN pages p ON p.id=t.page_id WHERE t.user_id=? ORDER BY t.created_at DESC",
    user.id,
  )).map((t) => ({ ...t, scope: "testresults" as const, ai: 0, marketplace_check: 0 }));
}

// Whether the id was one of this person's Test results tokens (then it is gone).
export async function revokeTestResultToken(user: Identity, tokenId: string) {
  if ((await run("DELETE FROM test_result_tokens WHERE id=? AND user_id=?", tokenId, user.id)).changes) {
    securityEvent("account.token_revoked", { actorId: user.id });
    return true;
  }
  return false;
}

// The person behind a Test results token for this plan. Only the bearer
// header counts – never a session cookie or a sign-in proxy's headers – so
// the import can be reached outside a login wall. 401: no or unknown token;
// 403: another plan, or its person may no longer edit the plan.
export async function identityFromTestResultToken(header: string | null, pageId: string): Promise<{ user: Identity; page: Page; tokenId: string }> {
  const match = header?.match(TOKEN);
  if (!match) throw new HttpError(401, "Ein Token für Testergebnisse fehlt.");
  const row = await one<User & { token_id: string; token_page: string; last_used_at: number | null }>(
    `SELECT u.*,t.id token_id,t.page_id token_page,t.last_used_at FROM test_result_tokens t JOIN users u ON u.id=t.user_id
     WHERE t.token_hash=? AND t.expires_at>? AND u.disabled=0 AND u.demo_until IS NULL`,
    hashToken(match[1]),
    Date.now(),
  );
  if (!row) throw new HttpError(401, "Ein Token für Testergebnisse fehlt.");
  if (row.token_page !== pageId) throw new HttpError(403, "Dieses Token gehört zu einem anderen Testplan.");
  const user: Identity = {
    id: row.id,
    name: row.name,
    email: row.email,
    disabled: row.disabled,
    created_at: row.created_at,
    avatar: row.avatar,
    demo_until: null,
    demo: false,
    groups: [],
    isAdmin: false,
    apiScope: "testresults",
    apiPage: row.token_page,
  };
  // Edit access now, not when the token was made; the plan not in the trash.
  const page = await requireTestPlan(user, pageId);
  if (page.deleted_at) throw new HttpError(403, "Der Testplan liegt im Papierkorb.");
  if (!row.last_used_at || Date.now() - row.last_used_at > 60_000) await run("UPDATE test_result_tokens SET last_used_at=? WHERE id=?", Date.now(), row.token_id);
  return { user, page, tokenId: row.token_id };
}

// The test plans a Test results token can be made for: those the person
// may edit, newest first (the plan picker in Settings → API).
export async function editableTestPlans(user: Identity) {
  const candidates = await all<{ id: string; title: string; workspace: string | null }>(
    `SELECT p.id,p.title,w.name workspace FROM pages p JOIN databases d ON d.page_id=p.id JOIN members m ON m.workspace_id=p.workspace_id AND m.user_id=?
     LEFT JOIN workspaces w ON w.id=p.workspace_id
     WHERE p.kind='database' AND p.deleted_at IS NULL AND d.fields LIKE '%"lastResult"%' ORDER BY p.updated_at DESC LIMIT 500`,
    user.id,
  );
  const plans: { id: string; title: string; workspace: string }[] = [];
  for (const c of candidates) {
    try {
      await requireTestPlan(user, c.id);
      plans.push({ id: c.id, title: c.title, workspace: c.workspace || "" });
    } catch {
      // Not editable for this person, or no test plan after all.
    }
    if (plans.length >= 200) break;
  }
  return plans;
}
