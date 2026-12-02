// MCP sign-in with the identity provider (lib/mcp-oauth.ts): access tokens
// are checked against the provider's published keys, issuer, audience and
// expiry, and stand for an account that signed in through the proxy before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-mcp-oauth-"));
process.env.APP_URL = "https://flowplan.example.test";
const ISSUER = "https://idp.example.test/realms/flowplan";
const { run, id } = await import("../lib/db");
const { PROXY_ISSUER } = await import("../lib/proxy-auth");
const oauth = await import("../lib/mcp-oauth");

// The provider: discovery document and JWKS, served by a stubbed fetch.
const { publicKey, privateKey } = await generateKeyPair("RS256");
const other = await generateKeyPair("RS256");
const jwk = {
  ...(await exportJWK(publicKey)),
  kid: "k1",
  alg: "RS256",
  use: "sig",
};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === `${ISSUER}/.well-known/openid-configuration`)
    return Response.json({
      issuer: ISSUER,
      jwks_uri: `${ISSUER}/protocol/openid-connect/certs`,
    });
  if (url === `${ISSUER}/protocol/openid-connect/certs`) return Response.json({ keys: [jwk] });
  return realFetch(input);
}) as typeof fetch;

const config = oauth.mcpOAuthConfig({
  MCP_OAUTH_ISSUER: ISSUER,
} as unknown as NodeJS.ProcessEnv)!;

async function token(claims: Record<string, unknown>, options: { key?: CryptoKey; expires?: string } = {}) {
  return new SignJWT({ scope: "openid profile", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER)
    .setAudience(config.resource)
    .setIssuedAt()
    .setExpirationTime(options.expires || "5m")
    .sign(options.key || privateKey);
}
const bearer = (t: string) => `Bearer ${t}`;

// Alice signed in through the proxy once; Dora's account is disabled.
const alice = id(),
  dora = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", alice, alice, "Alice", "alice@example.test");
await run("INSERT INTO users(id,subject,name,email,disabled) VALUES(?,?,?,?,1)", dora, dora, "Dora", "dora@example.test");
for (const [uid, name] of [
  [alice, "alice"],
  [dora, "dora"],
])
  await run(
    "INSERT INTO user_identities(id,user_id,provider,issuer,subject,email,created_at) VALUES(?,?,'proxy',?,?,?,?)",
    id(),
    uid,
    PROXY_ISSUER,
    name,
    `${name}@example.test`,
    Date.now(),
  );

test("off without MCP_OAUTH_ISSUER, and only over https", () => {
  assert.equal(oauth.mcpOAuthConfig({} as unknown as NodeJS.ProcessEnv), null);
  assert.equal(
    oauth.mcpOAuthConfig({
      MCP_OAUTH_ISSUER: "http://idp.example.test",
    } as unknown as NodeJS.ProcessEnv),
    null,
  );
  assert.equal(config.resource, "https://flowplan.example.test/api/mcp");
  assert.equal(config.audience, config.resource);
});

test("the metadata names the provider and the challenge points at it", () => {
  const meta = oauth.protectedResourceMetadata(config);
  assert.deepEqual(meta.authorization_servers, [ISSUER]);
  assert.equal(meta.resource, config.resource);
  assert.match(
    oauth.mcpChallenge(config),
    /resource_metadata="https:\/\/flowplan\.example\.test\/\.well-known\/oauth-protected-resource\/api\/mcp"/,
  );
  assert.equal(oauth.mcpChallenge(null), 'Bearer realm="flowplan"');
});

test("a valid token signs in the account that signed in through the proxy", async () => {
  const user = await oauth.identityFromMcpOAuth(bearer(await token({ preferred_username: "Alice" })), config);
  assert.equal(user?.id, alice);
  assert.equal(user?.apiScope, "read");
  assert.equal(user?.isAdmin, false);
  const writer = await oauth.identityFromMcpOAuth(
    bearer(
      await token({
        preferred_username: "alice",
        scope: "openid flowplan:write",
      }),
    ),
    config,
  );
  assert.equal(writer?.apiScope, "write");
  assert.equal(writer?.apiAi, undefined);
});

test("the AI scope gives the permission “AI and transcription”, like the API token checkbox", async () => {
  assert.equal(config.aiScope, "flowplan:ai");
  assert.ok(oauth.protectedResourceMetadata(config).scopes_supported.includes("flowplan:ai"));
  const plain = await oauth.identityFromMcpOAuth(bearer(await token({ preferred_username: "alice" })), config);
  assert.equal(plain?.apiAi, undefined);
  const ai = await oauth.identityFromMcpOAuth(
    bearer(await token({ preferred_username: "alice", scope: "openid flowplan:write flowplan:ai" })),
    config,
  );
  assert.equal(ai?.apiAi, true);
  assert.equal(ai?.apiScope, "write");
  const renamed = oauth.mcpOAuthConfig({ MCP_OAUTH_ISSUER: ISSUER, MCP_OAUTH_AI_SCOPE: "fp:ai" } as unknown as NodeJS.ProcessEnv)!;
  const custom = await oauth.identityFromMcpOAuth(bearer(await token({ preferred_username: "alice", scope: "openid fp:ai" })), renamed);
  assert.equal(custom?.apiAi, true);
});

test("bad tokens and unknown or disabled accounts sign in nobody", async () => {
  const none = async (header: string | null) => assert.equal(await oauth.identityFromMcpOAuth(header, config), null);
  await none(null);
  await none("Bearer fp_abcdefghijklmnopqrstuvwxyz");
  await none(bearer(await token({ preferred_username: "alice" }, { key: other.privateKey })));
  await none(bearer(await token({ preferred_username: "alice" }, { expires: "-1m" })));
  await none(
    bearer(
      await new SignJWT({ preferred_username: "alice" })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(ISSUER)
        .setAudience("someone-else")
        .setExpirationTime("5m")
        .sign(privateKey),
    ),
  );
  await none(
    bearer(
      await new SignJWT({ preferred_username: "alice" })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer("https://evil.example.test")
        .setAudience(config.resource)
        .setExpirationTime("5m")
        .sign(privateKey),
    ),
  );
  await none(bearer(await token({ preferred_username: "mallory" })));
  await none(bearer(await token({ preferred_username: "dora" })));
  await none(bearer(await token({})));
  // Off: even a valid token counts for nothing.
  assert.equal(await oauth.identityFromMcpOAuth(bearer(await token({ preferred_username: "alice" })), null), null);
});
