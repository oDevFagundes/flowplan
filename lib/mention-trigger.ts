// When "@" in a document opens the mention dialog (components/editor.tsx):
// at the start of a line (also after a line break or another inline node),
// after a space or after an opening bracket or quote. Anywhere else – after
// a letter or digit, as in an e-mail address – it is typed as it is.
import type { EditorState } from "@tiptap/pm/state";
import type { ResolvedPos } from "@tiptap/pm/model";

export function atOpensMention(state: EditorState) {
  return mentionStartsAt(state.selection.$from);
}

function mentionStartsAt($from: ResolvedPos) {
  if (!$from.parent.isTextblock || $from.parentOffset === 0) return true;
  // An inline node (line break, mention, image) reads as a line break here.
  const before = $from.parent.textBetween($from.parentOffset - 1, $from.parentOffset, "\n", "\n");
  return /^[\s\p{Ps}\p{Pi}"'«‹]$/u.test(before);
}

// The menus "@" and "/" open while typing. On a hardware keyboard the key
// opens them (handleKeyDown, which sees "@" or "/"). Android's on-screen
// keyboards name every key "Unidentified" (key code 229) and send the
// character as text input, often inside an IME composition (#207): then
// the character arriving as text opens them. `lastKey` is the key of the
// last keydown – when it was the character itself, the key handled it.
export function typedMenu(
  state: EditorState,
  from: number,
  to: number,
  text: string,
  lastKey: string,
): "mention" | "slash" | null {
  if ((text !== "@" && text !== "/") || lastKey === text) return null;
  const $from = state.doc.resolve(from);
  if ($from.parent.type.spec.code) return null;
  if (text === "/") return from === to ? "slash" : null;
  return mentionStartsAt($from) ? "mention" : null;
}

// ---- Plain-text comment boxes (components/mention-field.tsx) ----
// Page and record comments are plain text: "@" at the start of the box or
// after a space opens the mention list (openspec add-comment-mention-list,
// design §1), with the same pattern as the text comment composer. An "@"
// inside a word – an e-mail address – opens nothing.

export type TextMentionRange = { from: number; to: number; query: string };
export type MentionAgent = { id: string; handle: string; renamedFrom?: string };

export const TEXT_MENTION_AGENTS_MAX = 3;
const TEXT_TRIGGER = /(?:^|\s)@([\p{L}\p{N} ._-]{0,80})$/u;

// The "@" query that ends at the cursor: `from` is the index of the "@",
// `to` the cursor. `closedAt`: the "@" whose list was picked from or
// closed – it stays closed (the inserted "@Full Name " would match again).
export function textMentionQuery(text: string, cursor: number, closedAt: number | null = null): TextMentionRange | null {
  const match = TEXT_TRIGGER.exec(text.slice(0, cursor));
  if (!match) return null;
  const from = cursor - match[1].length - 1;
  return from === closedAt ? null : { from, to: cursor, query: match[1] };
}

// Puts "@mention " in place of the typed "@query"; the cursor after it.
// A space already after the range is kept, not doubled.
export function insertTextMention(text: string, range: { from: number; to: number }, mention: string) {
  const before = text.slice(0, range.from),
    after = text.slice(range.to),
    inserted = `@${mention}${/^\s/.test(after) ? "" : " "}`;
  return { text: before + inserted + after, cursor: before.length + inserted.length + (/^\s/.test(after) ? 1 : 0) };
}

// The server's boundaries (textAgentIds, lib/agents/mentions.ts): no letter,
// digit or _.+- before the "@", none of the handle's characters after it.
const HANDLE_AT = /(^|[^\p{L}\p{N}_.+-])@([a-z0-9][a-z0-9-]{1,63})(?![\p{L}\p{N}_-])/giu;

// The agents a text mentions, by their current or a reserved old handle,
// in order, each once. Only agents the list has seen are known.
export function mentionedAgentIds(text: string, agents: MentionAgent[]): string[] {
  const byHandle = new Map<string, string>();
  for (const a of agents) {
    byHandle.set(a.handle.toLowerCase(), a.id);
    if (a.renamedFrom) byHandle.set(a.renamedFrom.toLowerCase(), a.id);
  }
  const ids: string[] = [];
  for (const m of text.matchAll(HANDLE_AT)) {
    const agentId = byHandle.get(m[2].toLowerCase());
    if (agentId && !ids.includes(agentId)) ids.push(agentId);
  }
  return ids;
}

// The choices still worth offering (design §3): no agent already mentioned,
// no agent at all once three are. People always stay.
export function offeredMentions<T extends { id: string; kind?: "agent" }>(choices: T[], mentioned: string[]): T[] {
  const full = mentioned.length >= TEXT_MENTION_AGENTS_MAX;
  return choices.filter((c) => c.kind !== "agent" || (!full && !mentioned.includes(c.id)));
}
