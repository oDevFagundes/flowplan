// When "@" in a document opens the mention dialog (lib/mention-trigger.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { Node } from "@tiptap/pm/model";
import { documentSchema } from "../lib/document-schema";
import { atOpensMention, typedMenu, textMentionQuery, insertTextMention, mentionedAgentIds, offeredMentions } from "../lib/mention-trigger";

const schema = documentSchema();
const p = (...content: (string | Node)[]) => schema.nodes.paragraph.create(null, content.map((c) => (typeof c === "string" ? schema.text(c) : c)));
// The cursor at the end of the paragraph's content.
const at = (paragraph: Node) => {
  const doc = schema.nodes.doc.create(null, [paragraph]);
  const state = EditorState.create({ schema, doc });
  return atOpensMention(state.apply(state.tr.setSelection(TextSelection.create(doc, 1 + paragraph.content.size))));
};

test("“@” opens the mention dialog at the start of a line, after a space or an opening bracket or quote", () => {
  assert.equal(at(p()), true);
  assert.equal(at(p("Hallo ")), true);
  assert.equal(at(p("Hallo ")), true);
  assert.equal(at(p("siehe (")), true);
  assert.equal(at(p("„")), true);
  assert.equal(at(p("\"")), true);
  assert.equal(at(p("a", schema.nodes.hardBreak.create())), true);
});

test("after a letter or digit – an e-mail address – “@” is typed", () => {
  assert.equal(at(p("ada")), false);
  assert.equal(at(p("Mail an a")), false);
  assert.equal(at(p("user42")), false);
  assert.equal(at(p("Zoë")), false);
  assert.equal(at(p("first.last")), false);
  assert.equal(at(p("first_")), false);
});

// Android's on-screen keyboards (#207): keydown names the key
// "Unidentified" and "@" or "/" arrive as text input – committed or inside
// an IME composition. Then the text opens the menus; after keydown "@" or
// "/" the key did.
const typed = (paragraph: Node, text: string, lastKey = "Unidentified", code = false) => {
  const block = code ? schema.nodes.codeBlock.create(null, paragraph.content) : paragraph;
  const doc = schema.nodes.doc.create(null, [block]);
  const end = 1 + block.content.size;
  return typedMenu(EditorState.create({ schema, doc }), end, end, text, lastKey);
};

test("“@” and “/” typed as text by an Android keyboard open the mention dialog and the slash menu", () => {
  assert.equal(typed(p(), "@"), "mention");
  assert.equal(typed(p("Hallo "), "@"), "mention");
  assert.equal(typed(p("Hallo "), "@", "Process"), "mention");
  assert.equal(typed(p("siehe ("), "@"), "mention");
  assert.equal(typed(p("Hallo "), "/"), "slash");
  assert.equal(typed(p(), "/"), "slash");
});

test("typed as text, “@” in a word, in code, other text, or after the key itself opens nothing", () => {
  assert.equal(typed(p("ada"), "@"), null);
  assert.equal(typed(p("Hallo "), "@", "@"), null);
  assert.equal(typed(p("Hallo "), "/", "/"), null);
  assert.equal(typed(p("Hallo "), "@@"), null);
  assert.equal(typed(p("Hallo "), "a"), null);
  assert.equal(typed(p("x "), "@", "Unidentified", true), null);
  assert.equal(typed(p("x "), "/", "Unidentified", true), null);
});

// Page and record comments (plain text, components/mention-field.tsx).
const end = (text: string, closedAt: number | null = null) => textMentionQuery(text, text.length, closedAt);

test("plain comments: “@” at the start or after a space opens the list, inside a word it does not", () => {
  assert.deepEqual(end("Can @"), { from: 4, to: 5, query: "" });
  assert.deepEqual(end("@"), { from: 0, to: 1, query: "" });
  assert.deepEqual(end("line\n@re"), { from: 5, to: 8, query: "re" });
  assert.equal(end("ana@example.test"), null);
  assert.equal(end("ana@"), null);
  assert.equal(end("no at here"), null);
  // A name with a space keeps the list open.
  assert.deepEqual(end("Hi @Ana Ri"), { from: 3, to: 10, query: "Ana Ri" });
  // The cursor in the middle: only the text before it counts.
  assert.deepEqual(textMentionQuery("Hi @an there", 6), { from: 3, to: 6, query: "an" });
  // The "@" picked from or closed stays closed; a new one opens.
  assert.equal(end("Hi @Ana Ribeiro ", 3), null);
  assert.deepEqual(end("Hi @Ana Ribeiro and @", 3), { from: 20, to: 21, query: "" });
});

test("plain comments: a pick replaces the typed “@” text, a space after it, the cursor behind", () => {
  assert.deepEqual(insertTextMention("@an", { from: 0, to: 3 }, "Ana Ribeiro"), { text: "@Ana Ribeiro ", cursor: 13 });
  assert.deepEqual(insertTextMention("Can @rel", { from: 4, to: 8 }, "release-qa-assistant"), {
    text: "Can @release-qa-assistant ",
    cursor: 26,
  });
  // In the middle: the space already there is kept, not doubled.
  assert.deepEqual(insertTextMention("Hi @an please", { from: 3, to: 6 }, "Ana Ribeiro"), { text: "Hi @Ana Ribeiro please", cursor: 16 });
  assert.deepEqual(insertTextMention("Hi @an,", { from: 3, to: 6 }, "Ana Ribeiro"), { text: "Hi @Ana Ribeiro ,", cursor: 16 });
});

test("plain comments: agents already mentioned, by current or old handle, and the 3-agent cut", () => {
  const agents = [
    { id: "a", handle: "release-qa-assistant" },
    { id: "b", handle: "pruefer-testlaeufe", renamedFrom: "qa" },
    { id: "c", handle: "writer" },
    { id: "d", handle: "planner" },
  ];
  assert.deepEqual(mentionedAgentIds("Can @release-qa-assistant look?", agents), ["a"]);
  assert.deepEqual(mentionedAgentIds("@QA please", agents), ["b"]);
  assert.deepEqual(mentionedAgentIds("@qa and @pruefer-testlaeufe", agents), ["b"]);
  // Not a handle: inside an address, or a longer handle.
  assert.deepEqual(mentionedAgentIds("mail x@writer.test and @writer-2", agents), []);
  const choices = [
    { id: "a", kind: "agent" as const },
    { id: "d", kind: "agent" as const },
    { id: "p", name: "Ana" },
  ];
  assert.deepEqual(offeredMentions(choices, ["a"]).map((c) => c.id), ["d", "p"]);
  const three = mentionedAgentIds("@release-qa-assistant @qa @writer ", agents);
  assert.equal(three.length, 3);
  assert.deepEqual(offeredMentions(choices, three).map((c) => c.id), ["p"]);
});
