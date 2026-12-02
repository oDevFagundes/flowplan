// The "@" list of page and record comments (components/mention-field.tsx,
// openspec add-comment-mention-list) in a small DOM: "@" opens it with
// Agents and People, typing narrows it, ↓ + Enter picks without posting,
// a click picks, Esc closes only the list, and three agents leave people.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";

const win = new Window({ url: "http://127.0.0.1/" });
Object.assign(globalThis, {
  window: win,
  document: win.document,
  HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement,
  HTMLTextAreaElement: win.HTMLTextAreaElement,
  Element: win.Element,
  Node: win.Node,
});
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const everyone = [
  { id: "a1", name: "Release QA assistant", handle: "release-qa-assistant", email: "", kind: "agent" },
  { id: "a2", name: "Writer", handle: "writer", email: "", kind: "agent" },
  { id: "a3", name: "Planner", handle: "planner", email: "", kind: "agent" },
  { id: "a4", name: "Prüfer", handle: "pruefer-testlaeufe", email: "", kind: "agent" },
  { id: "u1", name: "Ana Ribeiro", email: "ana@example.test" },
  { id: "u2", name: "Jonas Weber", email: "jonas@example.test" },
];
const asked: string[] = [];
globalThis.fetch = (async (url: string) => {
  const q = new URL(url, "http://127.0.0.1").searchParams.get("q")!.toLocaleLowerCase();
  asked.push(url);
  const list = everyone.filter((c) => c.name.toLocaleLowerCase().includes(q) || (c.handle || "").includes(q));
  if (q === "qa") list.unshift({ id: "a4", name: "Prüfer", handle: "pruefer-testlaeufe", email: "", kind: "agent", renamedFrom: "qa" } as never);
  return { ok: true, json: async () => list } as Response;
}) as typeof fetch;

const React = await import("react");
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { MentionField } = await import("../components/mention-field");
const { LocaleProvider } = await import("../components/i18n");

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
let posted = 0;
let text = "";
function Box({ multiline }: { multiline?: boolean }) {
  const [value, setValue] = React.useState("");
  text = value;
  return React.createElement(
    "form",
    { onSubmit: (e: Event) => (e.preventDefault(), posted++) },
    React.createElement(MentionField, { value, onChange: setValue, pageId: "p1", rowId: "r1", multiline, "aria-label": "Comment" }),
  );
}
async function mount(multiline = false) {
  document.body.innerHTML = "";
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host as unknown as Element);
  await act(async () => root.render(React.createElement(LocaleProvider, { locale: "en", children: React.createElement(Box, { multiline }) })));
  const field = host.querySelector(multiline ? "textarea" : "input") as unknown as HTMLInputElement;
  field.focus();
  return { root, field, host };
}
async function type(field: HTMLInputElement, value: string) {
  const proto = Object.getPrototypeOf(field);
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.setSelectionRange(value.length, value.length);
    field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  await act(() => sleep(220));
}
async function key(field: HTMLInputElement, name: string) {
  await act(async () => {
    field.dispatchEvent(new win.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }) as unknown as Event);
  });
}
async function click(host: { querySelector: (s: string) => unknown }) {
  const option = host.querySelector('[role="option"]') as EventTarget;
  await act(async () => void option.dispatchEvent(new win.MouseEvent("click", { bubbles: true }) as unknown as Event));
}
const options = (host: { querySelectorAll: (s: string) => ArrayLike<{ textContent: string | null }> }) =>
  Array.from(host.querySelectorAll('[role="option"] .mention-option-text')).map((o) => o.textContent);
const groups = (host: { querySelectorAll: (s: string) => ArrayLike<{ textContent: string | null }> }) =>
  Array.from(host.querySelectorAll(".mention-group")).map((o) => o.textContent);

test("“@” opens Agents then People, typing narrows, ↓ + Enter picks without posting", async () => {
  const { root, field, host } = await mount();
  await type(field, "Can ana@example.test");
  assert.equal(!!host.querySelector('[role="listbox"]'), false, "no list inside a word");
  await type(field, "Can @");
  assert.equal(field.getAttribute("aria-expanded"), "true");
  assert.equal(field.getAttribute("role"), "combobox");
  assert.deepEqual(groups(host), ["Agents", "People"]);
  assert.equal(options(host).length, 6);
  await type(field, "Can @rel");
  assert.deepEqual(groups(host), ["Agents"]);
  assert.match(options(host)[0]!, /Release QA assistant.*@release-qa-assistant/);
  await type(field, "Can @ana");
  assert.deepEqual(options(host), ["Ana Ribeiro"]);
  assert.equal(field.getAttribute("aria-activedescendant"), host.querySelector('[role="option"]')!.getAttribute("id"));
  await type(field, "Can @a");
  await key(field, "ArrowDown");
  const second = host.querySelectorAll('[role="option"]')[1]!;
  assert.equal(second.getAttribute("aria-selected"), "true");
  await key(field, "ArrowUp");
  await key(field, "ArrowUp");
  // Wrapped round to the last entry: a person.
  await key(field, "Enter");
  assert.equal(posted, 0, "Enter picked, it did not post");
  assert.equal(text, "Can @Jonas Weber ");
  assert.equal(field.selectionStart, text.length);
  assert.equal(!!host.querySelector('[role="listbox"]'), false, "closed after the pick");
  await type(field, "Can @Jonas Weber and");
  assert.equal(!!host.querySelector('[role="listbox"]'), false, "the picked mention stays closed");
  act(() => root.unmount());
});

test("a click picks an agent by its handle; Esc closes only the list; old handles show as renamed", async () => {
  const { root, field, host } = await mount(true);
  await type(field, "Hi @rel");
  await click(host);
  assert.equal(text, "Hi @release-qa-assistant ");
  await type(field, "Hi @release-qa-assistant @qa");
  assert.match(options(host)[0]!, /@qa renamed to @pruefer-testlaeufe/);
  await click(host);
  assert.equal(text, "Hi @release-qa-assistant @pruefer-testlaeufe ");
  // Esc: the list closes, the text stays, the event goes no further.
  let reached = 0;
  document.addEventListener("keydown", () => reached++);
  await type(field, "Hi @release-qa-assistant @pruefer-testlaeufe @zz");
  assert.ok(host.querySelector('[role="listbox"]'));
  assert.match(host.textContent || "", /No person or agent matches “zz”/);
  await key(field, "Escape");
  assert.equal(!!host.querySelector('[role="listbox"]'), false);
  assert.equal(text, "Hi @release-qa-assistant @pruefer-testlaeufe @zz");
  assert.equal(reached, 0);
  act(() => root.unmount());
});

test("a fast Enter before the answer to the new query picks only what matches it", async () => {
  const { root, field } = await mount();
  await type(field, "@");
  // No wait: the list still holds the answer to "@".
  const proto = Object.getPrototypeOf(field);
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, "@jon");
    field.setSelectionRange(4, 4);
    field.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  await key(field, "Enter");
  assert.equal(text, "@Jonas Weber ");
  await act(() => sleep(220));
  act(() => root.unmount());
});

test("agents already mentioned are left out; with three, only people", async () => {
  const { root, field, host } = await mount();
  await type(field, "@");
  await type(field, "@release-qa-assistant @");
  assert.ok(!options(host).some((o) => /Release QA/.test(o!)));
  assert.ok(options(host).some((o) => /Writer/.test(o!)));
  await type(field, "@release-qa-assistant @writer @planner @");
  assert.deepEqual(groups(host), ["People"]);
  assert.deepEqual(options(host), ["Ana Ribeiro", "Jonas Weber"]);
  // A space without a match closes the list.
  await type(field, "@release-qa-assistant @writer @planner @zzz ");
  assert.equal(!!host.querySelector('[role="listbox"]'), false);
  assert.ok(asked.every((u) => u.includes("page=p1") && u.includes("row=r1")));
  act(() => root.unmount());
});
