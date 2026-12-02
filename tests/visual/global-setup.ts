import { request } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { request as httpRequest } from "node:http";
import { seedAccount, startProductionServer } from "../../scripts/production-server.mjs";
import { startFakeRuntime, type FakeRunContext } from "../helpers/fake-agents-runtime";
import { FIXED_TIME, STATE_FILE, STORAGE_FILE } from "./shared";

// One production server with an empty data directory for the whole run, an
// account and fixed example content (scripts/production-server.mjs).
export default async function globalSetup() {
  // A fake personal-agents for the agent page (tests/helpers/fake-agents-runtime.ts):
  // the server gets its address, so the agents module is on.
  const agent = { origin: "", databaseId: "" };
  const runtime = await startFakeRuntime({ script: (ctx) => agentScript(ctx, agent) });
  const server = await startProductionServer({ env: { AGENTS_URL: runtime.url, AGENTS_SERVICE_TOKEN: runtime.token } });
  agent.origin = server.origin;
  const api = await request.newContext({ baseURL: server.origin, extraHTTPHeaders: { "Accept-Language": "de-DE,de;q=0.9" } });
  const ids = await seedAccount(api, server.origin);
  agent.databaseId = ids.databaseId;
  fixEditTimes(server.data);
  mkdirSync(dirname(STORAGE_FILE), { recursive: true });
  await api.storageState({ path: STORAGE_FILE });
  await api.dispose();
  writeFileSync(STATE_FILE, JSON.stringify({ origin: server.origin, dataDir: server.data, ...ids }));
  return async () => {
    await server.stop();
    await runtime.close();
  };
}

// The agent's answer in the visual test (screens.spec.ts, "agent page"): it
// reads the project database over Flowplan's MCP endpoint with the run
// token, suggests a record and answers with a citation.
async function agentScript(ctx: FakeRunContext, agent: { origin: string; databaseId: string }) {
  let n = 0;
  const call = async (name: string, args: Record<string, unknown>) => {
    const callId = `c${++n}`;
    ctx.emit({ type: "tool-call", callId, tool: name, input: args });
    const answer = (await mcp(agent.origin, ctx.body.runToken, { name, arguments: args })) as {
      result: { content: { text: string }[]; structuredContent?: { flowplanSuggestion?: { id: string; summary: string } } };
    };
    ctx.emit({ type: "tool-result", callId, tool: name, preview: answer.result.content.map((c) => c.text).join("").slice(0, 200) });
    const s = answer.result.structuredContent?.flowplanSuggestion;
    if (s) ctx.emit({ type: "suggestion", callId, tool: name, suggestionId: s.id, summary: s.summary });
  };
  await call("query_database", { databaseId: agent.databaseId });
  await call("create_record", { databaseId: agent.databaseId, properties: { title: "Release-Notizen prüfen" } });
  ctx.emit({ type: "text", text: `Im [Projekte](#page=${agent.databaseId})-Board sind zwei Aufgaben offen; „Release vorbereiten“ ist am dringendsten. Ich schlage eine Aufgabe für die Release-Notizen vor.` });
  ctx.usage.inputTokens += 1200;
  ctx.usage.outputTokens += 80;
}
// Flowplan's MCP endpoint as personal-agents calls it: directly, not
// through the public address (Host flowplan:3000).
function mcp(origin: string, token: string, params: Record<string, unknown>) {
  const url = new URL("/api/mcp", origin);
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
  return new Promise<unknown>((resolve, reject) => {
    const req = httpRequest(
      { host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers: { host: "flowplan:3000", authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } },
      (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(text));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

// The seed's edits land in whichever second the run reaches them, so the
// start page's "Zuletzt bearbeitet" came in a different order from run to
// run. The pages get fixed edit times just before FIXED_TIME instead (all
// "gerade eben"), newest first in this order.
const EDIT_ORDER = ["Projektbriefing", "Projekte", "Willkommen bei Flowplan", "Team-Handbuch"];
function fixEditTimes(dataDir: string) {
  const db = new DatabaseSync(join(dataDir, "flowplan.sqlite"));
  try {
    // The running server may be writing just then (data steps and background
    // jobs right after the start): wait for its lock instead of failing.
    db.exec("PRAGMA busy_timeout = 15000");
    const set = db.prepare("UPDATE pages SET updated_at=? WHERE title=? AND deleted_at IS NULL");
    EDIT_ORDER.forEach((title, i) => {
      const at = new Date(FIXED_TIME.getTime() - (i + 1) * 5000).toISOString().slice(0, 19).replace("T", " ");
      set.run(at, title);
    });
  } finally {
    db.close();
  }
}
