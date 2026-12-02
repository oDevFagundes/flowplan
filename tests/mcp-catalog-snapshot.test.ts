// The MCP server's answer to tools/list, prompts/list and initialize, kept
// as a fixture (tests/fixtures/mcp-catalog.json): moving the tool
// definitions into lib/tools/catalog.ts (openspec add-agents, task 2.1)
// must not change what an MCP client sees. A deliberate change regenerates
// the fixture: UPDATE_MCP_SNAPSHOT=1 node --import tsx --test tests/mcp-catalog-snapshot.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-mcp-snapshot-"));
process.env.APP_URL = "https://flowplan.example.test";
const { run, id } = await import("../lib/db");
const { handleMcpMessage } = await import("../lib/mcp");
const { saveInstanceSettings } = await import("../lib/instance-settings");
import type { Identity } from "../lib/types";

const FIXTURE = new URL("./fixtures/mcp-catalog.json", import.meta.url);

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Ana", "ana@example.test");
const base = { id: uid, subject: uid, name: "Ana", email: "ana@example.test", groups: [], isAdmin: false } as unknown as Identity;
const tokens: Record<string, Identity> = {
  read: { ...base, apiScope: "read" },
  write: { ...base, apiScope: "write" },
  writeAi: { ...base, apiScope: "write", apiAi: true },
  clipper: { ...base, apiScope: "clipper", apiAi: true },
};

let seq = 0;
const rpc = async (user: Identity, method: string, params: Record<string, unknown> = {}) =>
  ((await handleMcpMessage(user, { jsonrpc: "2.0", id: ++seq, method, params })) as unknown as { result: Record<string, unknown> }).result;

async function capture() {
  const out: Record<string, unknown> = {};
  for (const [name, user] of Object.entries(tokens))
    out[name] = {
      instructions: (await rpc(user, "initialize", { protocolVersion: "2025-06-18" })).instructions,
      tools: (await rpc(user, "tools/list")).tools,
      prompts: (await rpc(user, "prompts/list")).prompts,
    };
  // With modules switched off for the instance, their tools and prompts go.
  await saveInstanceSettings({ modulesOff: ["workflows", "testplans", "skills", "ai"] });
  out.modulesOff = {
    tools: (await rpc(tokens.writeAi, "tools/list")).tools,
    prompts: (await rpc(tokens.writeAi, "prompts/list")).prompts,
  };
  await saveInstanceSettings({ modulesOff: [] });
  return JSON.parse(JSON.stringify(out));
}

test("tools/list, prompts/list and initialize answer as recorded", async () => {
  const now = await capture();
  if (process.env.UPDATE_MCP_SNAPSHOT) writeFileSync(FIXTURE, `${JSON.stringify(now, null, 1)}\n`);
  assert.deepEqual(now, JSON.parse(readFileSync(FIXTURE, "utf8")));
});
