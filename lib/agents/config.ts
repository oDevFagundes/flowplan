// Where personal-agents runs (design §14): AGENTS_URL (on the server
// http://personal-agents:8080) and the service token Flowplan sends it.
// Without AGENTS_URL the agents module stays off (lib/instance-settings.ts).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { demoSignInAllowed } from "../e2e-build";

// The browser specs (tests/browser/agents.spec.ts) start a fake runtime
// while their server already runs: on servers that take the demo sign-in
// only (`next dev`, the specs' build with FLOWPLAN_E2E_DEMO=1 – never a
// production server), its address may come from e2e-agents.json in the data
// directory instead of the environment.
function e2eRuntime(): { url?: string; token?: string } {
  if (!demoSignInAllowed()) return {};
  const file = join(/* turbopackIgnore: true */ process.env.FLOWPLAN_DATA_DIR || "./data", "e2e-agents.json");
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { url?: string; token?: string }) : {};
  } catch {
    return {};
  }
}

export const agentsUrl = () => (process.env.AGENTS_URL || e2eRuntime().url || "").trim().replace(/\/+$/, "");
export const agentsConfigured = () => !!agentsUrl();
export const agentsServiceToken = () => (process.env.AGENTS_SERVICE_TOKEN || e2eRuntime().token || "").trim();
