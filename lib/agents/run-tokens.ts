// Run tokens (openspec add-agents design §13): for each run Flowplan mints a
// random token (fprun_…) and keeps only its hash. It names the run, the
// acting person, the agent and its version, the scope and the trigger. It
// works until the run ends, Flowplan stops it, or 15 minutes after minting,
// whichever comes first, never with administration rights, and only on
// requests that reach Flowplan directly on the internal network: a request
// that came through the public proxy (X-Forwarded-For/-Host) is refused.
import { createHash, randomBytes } from "node:crypto";
import { one, run } from "../db";
import { securityEvent } from "../security-events";
import type { Identity, User } from "../types";
import type { AgentTrigger } from "./types";

export const RUN_TOKEN_TTL_MS = 15 * 60_000;
const PREFIX = "fprun_";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export type RunTokenInput = {
  runId: string;
  pageId: string;
  agentVersion: number;
  actingUserId: string;
  scope: "read" | "write";
  trigger: AgentTrigger;
};

export async function mintRunToken(input: RunTokenInput) {
  const token = `${PREFIX}${randomBytes(32).toString("base64url")}`;
  const now = Date.now();
  await run(
    "INSERT INTO agent_run_tokens(token_hash,run_id,page_id,agent_version,acting_user_id,scope,trigger,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?)",
    hash(token),
    input.runId,
    input.pageId,
    input.agentVersion,
    input.actingUserId,
    input.scope,
    input.trigger,
    now,
    now + RUN_TOKEN_TTL_MS,
  );
  return token;
}

// At done, on Stop, or when the run fails: the run's tokens stop working.
export async function revokeRunTokens(runId: string) {
  await run("UPDATE agent_run_tokens SET revoked_at=? WHERE run_id=? AND revoked_at IS NULL", Date.now(), runId);
}

export const isRunToken = (authorization: string | null) => !!authorization && /^Bearer\s+fprun_/.test(authorization);
// Traefik (and any proxy in front of the public address) adds these.
export const cameThroughProxy = (headers: Headers) => !!(headers.get("x-forwarded-for") || headers.get("x-forwarded-host"));

// The person a run token acts for, as an Identity with the run attached; null
// for anything that is not a valid run token on a direct request.
export async function identityFromRunToken(authorization: string | null, headers: Headers): Promise<Identity | null> {
  const match = authorization?.match(/^Bearer\s+(fprun_[A-Za-z0-9_-]{20,100})$/);
  if (!match) return null;
  if (cameThroughProxy(headers)) {
    securityEvent("agent.run_token_forwarded", { headers, detail: "run token on a request through the public proxy" });
    return null;
  }
  const row = await one<User & { run_id: string; page_id: string; agent_version: number; scope: "read" | "write"; trigger: string }>(
    `SELECT u.*,t.run_id,t.page_id,t.agent_version,t.scope,t.trigger FROM agent_run_tokens t JOIN users u ON u.id=t.acting_user_id
     WHERE t.token_hash=? AND t.revoked_at IS NULL AND t.expires_at>? AND u.disabled=0 AND u.demo_until IS NULL`,
    hash(match[1]),
    Date.now(),
  );
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    disabled: row.disabled,
    created_at: row.created_at,
    avatar: row.avatar,
    demo_until: null,
    demo: false,
    // Like API tokens: no groups from the identity provider, never an administrator.
    groups: [],
    isAdmin: false,
    apiScope: row.scope,
    agentRun: { runId: row.run_id, pageId: row.page_id, agentVersion: Number(row.agent_version), scope: row.scope, trigger: row.trigger },
  };
}
