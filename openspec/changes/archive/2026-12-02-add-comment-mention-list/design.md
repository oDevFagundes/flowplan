# Design

## Context

See proposal.md for why. What exists today:

- **Three plain comment boxes** post `comment.create` with a text body:
  - the page's comment panel, a `<textarea>` in `components/workspace-app.tsx`;
  - the record panel, an `<input>` in `components/database-view.tsx` (around line 6674);
  - the comment field of a card in the database feed, an `<input>` in `components/database-feed.tsx`.
- **Text comments** (`components/comment-composer.tsx`) are a Tiptap editor with a mention list (`.comment-mention-picker`) fed by `GET /api/threads/mentions?page=&row=&q=`.
- **That endpoint** (`inlineMentionCandidates`, `lib/inline-comments.ts`) returns:
  - agents from `agentMentionCandidates` (`lib/agents/mentions.ts`), already filtered to those the person can mention on this page or record, with `renamedFrom` for reserved old handles, at most 20;
  - members who may read the page and the record (guests: only themselves), at most 100 in all.
- **The server already resolves plain-text mentions** when a comment is saved:
  - people by `@Full Name` or `@email`, longest match first (`commentTextMentions`, `lib/comment-recipients.ts`), notified once as a mention;
  - agents by `@handle` or a reserved old handle (`textAgentIds`, `lib/agents/mentions.ts`), at most 3 per comment.

## Goals / Non-Goals

**Goals:**
- One mention text field used by all three plain comment boxes, behaving as `specs/comment-mentions/spec.md` describes.
- No server or schema change: what the list inserts is exactly what the server already resolves.

**Non-Goals:**
- Turning plain comments into rich text with mention chips. The body stays plain text, so search, exports, webhooks and issue sync stay as they are.
- Changing the text comment composer, which keeps its own list.
- Mentions in whiteboard comments, form answers or chat.

## Decisions

### 1. A plain text field with a list, not the rich composer
A new client component, `MentionField`, renders the existing `<textarea>` or `<input>` (prop `multiline`) and the floating list. It reads the text before the cursor, opens on `/(?:^|\s)@([\p{L}\p{N} ._-]{0,80})$/u` (the same pattern as the composer), and on pick replaces that range and sets the cursor after the inserted text.

*Alternative:* reuse `CommentComposer` (Tiptap) in the three boxes. Rejected: it stores rich content and mention nodes, which `comment.create` for page and record comments doesn't take, and it would change how these comments are stored, searched and exported. That is a larger change than a list.

### 2. Insert what the server already resolves
An agent is inserted as `@handle` (the current handle, also when picked through an old one). A person is inserted as `@Full Name`, the form `commentTextMentions` matches, longest name first, so "@Anna Berg" isn't read as "Anna".

*Alternative:* insert `@username` or a hidden ID and teach the server to resolve it. Rejected: the server already notifies by full name, and a hidden ID can't live in a plain text body.

**Edge case:** two members with the same full name both match the same text. Today's server behaviour notifies one of them (the first longest match). The list shows the e-mail under the name only when two listed people share a name, so the person sees the clash. Resolving it on the server is left out (see Open Questions).

### 3. The 3-agent limit and "already mentioned" are checked in the client while writing
The endpoint knows nothing about the text being written, so `MentionField` drops agents whose handle or reserved old handle already appears in the text, and drops all agents once 3 distinct agents appear. The server keeps its own limit (`mentionAgents`), which stays the rule; the client only stops offering what would be refused.

### 4. Fetch as the person types, cancel stale answers
The list asks `/api/threads/mentions` with the text after `@`, about 150 ms after the last keystroke, and aborts the previous request. The endpoint already sends `Cache-Control: no-store`. The first `@` asks with an empty query, which lists the first agents and people.

### 5. Look and accessibility
- **Look:** the list floats above the field (below it when there is no room above), the width of the field, with the `.comment-mention-picker` option styles plus group headings "Agents" and "People", an icon for agents and initials for people, as in the prototype.
- **Accessibility:** combobox pattern: the field has `role="combobox"`, `aria-expanded`, `aria-controls` and `aria-activedescendant`; options are `role="option"` with `aria-selected`.
- **Keys:** while the list is open, Enter and Tab pick, and ↑/↓ move. Esc closes only the list, so the panel's own Esc (closing comments) doesn't fire. The page panel's Cmd/Ctrl+Enter still posts.

### 6. Where it is used
`MentionField` replaces the field in the three boxes. Each passes its `pageId` and `rowId` (record panel and feed: the record), so the endpoint filters people and agents for that record.

## Risks / Trade-offs

- **[A person's name changes after the comment is written]** → the comment keeps the old name as text, as today; notifications were sent when it was posted.
- **[Long member lists]** → the endpoint caps at 100 and filters by the typed text; the list shows the first matches and narrows as the person types.
- **[Two people with the same full name]** → shown with their e-mail in the list; the server still notifies only one (Open Questions).
- **[The record feed's one-line input is small]** → the list floats above it and doesn't change the card's layout.

## Migration Plan

Client only. No data to migrate. Rollback: revert the component and the three call sites.

## Open Questions

- Should the server notify every member whose full name matches when two share it? That would change `commentTextMentions`, which this change leaves alone.
