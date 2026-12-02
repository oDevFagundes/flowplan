# Proposal

## Why

Page and record comments are plain text boxes. Typing `@` there shows nothing, so people don't know they can mention someone, have to remember exact names and agent handles, and mistype them; a mistyped name notifies nobody and a mistyped handle starts no agent. Text comments (on a passage) already have a mention list, and the agent mentions of `add-agents` made the gap visible: the maintainer tried to mention an agent in a page comment and found nothing to pick from.

## What Changes

- Typing `@` in the comment box of a page or a record opens a floating list above the box, as in the prototype (https://claude.ai/artifact/HeFtD2KsXM4qFjCgcYCqFE).
- The list has two groups, **Agents** first, then **People**, and narrows as the person types, by name or handle. An old agent handle that is still reserved shows as "@old renamed to @new".
- Only agents the person can mention here are listed: active, mentions switched on, the page inside the agent's context, a person who may use it. Agents the person can't use are left out, not shown greyed. An agent already mentioned in the comment is left out, and once the comment mentions 3 agents no more agents are offered.
- People are the members who may read the page or record, as in text comments. Guests are offered nobody but themselves.
- Keyboard: ↑ and ↓ move, Enter or Tab picks, Esc closes; the mouse picks too. The list follows the combobox pattern for screen readers.
- Picking an agent inserts `@handle `. Picking a person inserts `@Full Name `, which the server already turns into a mention notification for that person (`commentTextMentions`), so the picked person is notified.
- No change to how comments are saved, to who is notified, or to agent mention runs.

## Capabilities

### New Capabilities
- `comment-mentions`: picking people and agents to mention while writing a page or record comment, and what a picked mention does.

### Modified Capabilities
- (none) The agent mention behaviour stays as `add-agents` specifies it (`agents/agent-triggers`, "Mention in a comment", "Several agents in one comment"); this change only adds the way to pick one.

## Impact

- **Client:** a shared mention text box (new component) used by the page comment form in `components/workspace-app.tsx` and the record comment form reached through `components/database-view.tsx`. The list styles follow `.comment-mention-picker` in `app/globals.css`.
- **API:** reuses `GET /api/threads/mentions?page=&row=&q=` (`inlineMentionCandidates` in `lib/inline-comments.ts`), which already returns usable agents (`agentMentionCandidates` in `lib/agents/mentions.ts`), old handles and the people who may read the page or record. No new endpoint, no schema change.
- **Server:** none expected; mentions of people by `@Full Name` and of agents by `@handle` in plain comments already work.
- **Dependency:** needs `add-agents` group 9 (agent mentions in comments). This change is planned on a branch made from `add-agents-impl` and lands after it.
- **Help:** the comments help page (en, de) gains a line on the `@` list.
