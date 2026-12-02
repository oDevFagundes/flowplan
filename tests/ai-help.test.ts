import { test } from "node:test";
import assert from "node:assert/strict";
import { helpCandidates, stem } from "../lib/ai/help";

const top = (locale: "de" | "en", question: string, n = 3) =>
  helpCandidates(locale, question.split(" ")).slice(0, n).map((s) => `${s.slug}#${s.heading}`);

test("help: short verb forms meet the help's infinitives", () => {
  assert.equal(stem("teile"), stem("teilen"));
  assert.equal(stem("seite"), stem("seiten"));
  assert.equal(stem("lege"), "lege");
});

test("help: 'how do I create …' finds the page about it and how to start", () => {
  assert.match(top("de", "wie erstelle ich einen workflow")[0], /^workflows#/);
  assert.ok(top("de", "wie erstelle ich einen workflow").some((s) => /^workflows#(Erste Schritte|Wie ein Workflow beginnt)/.test(s)));
  assert.match(top("en", "how do I create a workflow")[0], /^workflows#First steps/);
  assert.equal(top("de", "wie lege ich eine datenbank an")[0], "databases#Datenbank anlegen");
});

test("help: sharing questions reach the sharing page", () => {
  assert.match(top("de", "wie teile ich eine seite")[0], /^sharing#/);
  assert.match(top("en", "how do I share a page")[0], /^sharing#/);
});

test("help: topic questions keep their sections", () => {
  assert.equal(top("de", "2fa einrichten")[0], "sign-in#Zwei-Faktor-Anmeldung");
  assert.equal(top("de", "journal pin")[0], "journal#PIN-Sperre");
  assert.equal(top("de", "kalender synchronisieren google")[0], "views#Mit Google Kalender oder Outlook synchronisieren");
});

test("help: version markers are part of neither a heading nor its link", async () => {
  const docs = (await import("../lib/ai/help-docs.json", { with: { type: "json" } })).default as Record<
    "de" | "en",
    { heading: string; anchor: string }[]
  >;
  for (const s of [...docs.de, ...docs.en]) {
    assert.doesNotMatch(s.heading, /\{since=/, s.heading);
    assert.doesNotMatch(s.anchor, /-since-\d+-\d+-\d+/, s.anchor);
  }
});

test("help: agents (openspec add-agents task 5.4) – Ask AI finds how to create one", () => {
  assert.equal(top("en", "how do I create an agent")[0], "agents#Create an agent");
  assert.equal(top("de", "wie erstelle ich einen agenten")[0], "agents#Agent anlegen");
  assert.equal(top("de", "wie lege ich einen agenten an")[0], "agents#Agent anlegen");
});

test("help: agent schedules (openspec add-agents task 8.3) – Ask AI finds how to schedule one", () => {
  assert.equal(top("en", "how do I run an agent on a schedule every morning")[0], "agents#Schedules");
  assert.equal(top("de", "wie lasse ich einen agenten nach zeitplan laufen")[0], "agents#Zeitpläne");
});

test("help: agent mentions (openspec add-agents task 9.5) – Ask AI finds how to mention one in a comment", () => {
  assert.equal(top("en", "how do I mention an agent in a comment")[0], "agents#Mentions in comments");
  assert.equal(top("de", "wie erwähne ich einen agenten in einem kommentar")[0], "agents#Erwähnungen in Kommentaren");
});

test("help: agents in Ask AI (openspec add-agents task 10.1) – Ask AI finds how to pick an agent there", () => {
  assert.equal(top("en", "how do I ask an agent in the ask ai panel")[0], "agents#Agents in Ask AI");
  assert.equal(top("de", "wie frage ich einen agenten in ki fragen")[0], "agents#Agenten in „KI fragen“");
});

test("help: the agent as a workflow step (openspec add-agents task 11.1) – Ask AI finds the node", () => {
  assert.equal(top("en", "how do I use an agent as a workflow step")[0], "agents#Workflow step");
  assert.equal(top("de", "wie nutze ich einen agenten als workflow-schritt")[0], "agents#Workflow-Schritt");
});

test("help: agents over MCP (openspec add-agents task 12) – Ask AI finds how to call an agent from Claude Code", () => {
  assert.equal(top("en", "how do I ask an agent over mcp from claude code")[0], "agents#Over MCP");
  assert.equal(top("de", "wie frage ich einen agenten über mcp aus claude code")[0], "agents#Über MCP");
});

test("help: the @ list in page and record comments (openspec add-comment-mention-list task 2.5) – Ask AI finds it", () => {
  assert.equal(top("en", "how do I pick someone from the mention list in a page comment")[0], "collaboration#Mention list in comments");
  assert.equal(top("de", "wie wähle ich jemanden aus der erwähnungsliste in einem seitenkommentar")[0], "collaboration#Erwähnungsliste in Kommentaren");
});
