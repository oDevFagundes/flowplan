// MCP sign-in with the instance's identity provider (OAuth 2.1, MCP
// authorization spec): an MCP client (Claude Code, …) opens the provider's
// login in the browser and calls /api/mcp with the access token it gets.
// Flowplan is only the resource server here: it publishes where to sign in
// (protected resource metadata, RFC 9728) and checks each access token
// against the provider's published keys. Personal API tokens (fp_…) keep
// working next to it, see app/api/mcp/handler.ts.
//
// Off unless MCP_OAUTH_ISSUER is set. Settings:
//   MCP_OAUTH_ISSUER      the provider's issuer, e.g. a Keycloak realm
//                         (https://idp.example.org/realms/flowplan)
//   MCP_OAUTH_AUDIENCE    what the access token's "aud" must contain
//                         (default: the resource, <APP_URL>/api/mcp). Keycloak
//                         sets it with an audience mapper on the client.
//   MCP_OAUTH_USER_CLAIM  the claim that names the person (default
//                         preferred_username) – the same name the proxy
//                         sign-in (AUTH_PROXY_USER_HEADER) uses.
//   MCP_OAUTH_WRITE_SCOPE a scope that gives the write tools (default
//                         flowplan:write); without it the reading tools only.
//   MCP_OAUTH_AI_SCOPE    a scope that gives the permission "KI und
//                         Transkription" (default flowplan:ai), as the
//                         checkbox does for an API token: ask_agent and the
//                         other AI tools. The administration's switch for
//                         tokens (lib/ai/token-access.ts) still applies.
//
// Accounts are never created here: the token's user name must belong to an
// account that already signed in through the browser (proxy sign-in), so
// the provider, the login wall and Flowplan agree on who the person is.
// Like an API token, an MCP token never carries administration rights.
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { appUrl } from "./auth";
import { db } from "./db-driver";
import { identityOwner } from "./identities";
import { PROXY_ISSUER } from "./proxy-auth";
import type { Identity, User } from "./types";

export type McpOAuthConfig = {
  issuer: string;
  audience: string;
  resource: string;
  userClaim: string;
  writeScope: string;
  aiScope: string;
};

// Asymmetric only: a token signed with a shared secret could have been made
// by anyone who holds that secret, not just the provider.
const ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];

export function mcpOAuthConfig(env: NodeJS.ProcessEnv = process.env): McpOAuthConfig | null {
  const issuer = env.MCP_OAUTH_ISSUER?.trim().replace(/\/+$/, "");
  if (!issuer) return null;
  if (!issuer.startsWith("https://")) {
    console.warn("flowplan: MCP_OAUTH_ISSUER must be an https:// address; MCP sign-in stays off");
    return null;
  }
  const resource = `${appUrl()}/api/mcp`;
  return {
    issuer,
    resource,
    audience: env.MCP_OAUTH_AUDIENCE?.trim() || resource,
    userClaim: env.MCP_OAUTH_USER_CLAIM?.trim() || "preferred_username",
    writeScope: env.MCP_OAUTH_WRITE_SCOPE?.trim() || "flowplan:write",
    aiScope: env.MCP_OAUTH_AI_SCOPE?.trim() || "flowplan:ai",
  };
}

// RFC 9728: where an MCP client learns which provider signs it in.
export function protectedResourceMetadata(config: McpOAuthConfig) {
  return {
    resource: config.resource,
    authorization_servers: [config.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: ["openid", "profile", "email", config.writeScope, config.aiScope],
    resource_name: "Flowplan",
  };
}

// The 401's hint for MCP clients (RFC 9728 §5.1).
export function mcpChallenge(config: McpOAuthConfig | null) {
  if (!config) return 'Bearer realm="flowplan"';
  return `Bearer realm="flowplan", resource_metadata="${appUrl()}/.well-known/oauth-protected-resource/api/mcp"`;
}

// The provider's keys, found through its discovery document and cached by
// jose (refetched when a token names an unknown key).
let keys: {
  issuer: string;
  set: ReturnType<typeof createRemoteJWKSet>;
} | null = null;
async function keySet(issuer: string) {
  if (keys?.issuer === issuer) return keys.set;
  const res = await fetch(`${issuer}/.well-known/openid-configuration`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`MCP sign-in: discovery of ${issuer} answered ${res.status}`);
  const meta = (await res.json()) as { issuer?: string; jwks_uri?: string };
  if (meta.issuer !== issuer || !meta.jwks_uri?.startsWith("https://"))
    throw new Error("MCP sign-in: the provider's discovery document does not match MCP_OAUTH_ISSUER");
  keys = { issuer, set: createRemoteJWKSet(new URL(meta.jwks_uri)) };
  return keys.set;
}

function scopes(payload: JWTPayload) {
  const scope = payload.scope;
  return typeof scope === "string" ? scope.split(" ").filter(Boolean) : [];
}

// The person an access token stands for, or null (no token, a fp_ token,
// a bad or expired token, an unknown or disabled account).
export async function identityFromMcpOAuth(header: string | null, config = mcpOAuthConfig()): Promise<Identity | null> {
  if (!config) return null;
  const match = header?.match(/^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/);
  if (!match) return null;
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(match[1], await keySet(config.issuer), {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ALGORITHMS,
      clockTolerance: 30,
    }));
  } catch {
    return null;
  }
  const name = payload[config.userClaim];
  if (typeof name !== "string" || !name.trim()) return null;
  const userId = await identityOwner(PROXY_ISSUER, name.trim().toLowerCase());
  if (!userId) return null;
  const user = await db.one<User>("SELECT * FROM users WHERE id=? AND disabled=0 AND demo_until IS NULL", userId);
  if (!user) return null;
  const granted = scopes(payload);
  return {
    ...user,
    demo_until: null,
    demo: false,
    groups: [],
    isAdmin: false,
    apiScope: granted.includes(config.writeScope) ? "write" : "read",
    ...(granted.includes(config.aiScope) ? { apiAi: true } : {}),
  };
}
