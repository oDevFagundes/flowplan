// Every place that switches on page kinds decides about agents (openspec
// add-agents, task 1.2). Exhaustive records are checked by the compiler;
// this finds the other switches – `kind === "workflow"`, lists of kinds –
// and fails when a file has one but says nothing about "agent", unless it
// is listed below with the reason it does not apply.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const NOT_FOR_AGENTS: Record<string, string> = {
  "components/inbound-mail-settings.tsx": "only documents, databases and workflows receive e-mail",
  "lib/inbound-mail.ts": "only documents, databases and workflows receive e-mail",
  "components/marketplace.tsx": "marketplace packages carry no agents",
  "lib/marketplace-check.ts": "marketplace packages carry no agents",
  "components/workflow/config-form.tsx": "a workflow's own node settings",
  "lib/workflows/store.ts": "a workflow's own storage",
  "lib/ai/quota.ts": "the usage kind of a quota row, not a page kind",
  // Workflows are hidden from guests (#168); agents are visible to them and
  // only usable when the instance allows AI for guests (agent-pages spec).
  "lib/bootstrap-pages.ts": "the guest filter for workflows",
  "lib/library-server.ts": "the guest filter for workflows",
  "lib/page-share.ts": "workflows are shared with full members only; agents like other pages",
  "components/agent/model.ts": "the trigger of an agent run (\"workflow\" step), not a page kind",
};
const SWITCH = /kind\s*(===|!==)\s*"workflow"|"notebook",\s*"workflow"|\bworkflow:\s*"workflow"|case\s+"workflow":/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) return [];
    return statSync(path).isDirectory() ? walk(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

test("every page-kind switch has an agent case or a reason why not", () => {
  const files = ["lib", "components", "app"].flatMap(walk).filter((f) => !f.startsWith("lib/marketplace-official") && !f.startsWith("lib/marketplace-package"));
  const switching = files.filter((f) => SWITCH.test(readFileSync(f, "utf8")));
  assert.ok(switching.length > 15, "the pattern still finds the switches");
  const missing = switching.filter((f) => !NOT_FOR_AGENTS[f] && !/["']agent["']|\bagent:\s*["']/.test(readFileSync(f, "utf8")));
  assert.deepEqual(missing, []);
  // The list stays current: every excused file still switches on kinds.
  for (const f of Object.keys(NOT_FOR_AGENTS)) assert.ok(switching.includes(f), `${f} no longer switches on page kinds`);
});
