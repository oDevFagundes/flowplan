# Tasks

Client-only change on top of `add-agents` group 9 (design §6). Test rule for this machine: run only the test files you touch at `--test-concurrency=2`, plus `npm run typecheck` and the browser spec named below. Start the full suite on GitHub with `gh workflow run tests.yml -R oDevFagundes/flowplan --ref add-comment-mention-list`.

## 1. The mention field

- [x] 1.1 Write `lib/mention-trigger.ts` (client-safe): find the `@` query before the cursor with the composer's pattern (design §1), ignoring an `@` inside a word; replace that range with an inserted mention and return the new text and cursor position; list the agents already mentioned in a text (current or reserved old handle) and whether 3 are mentioned (design §3). Verify: unit tests cover "Can @" opening, "ana@example.test" not opening, a query with a space in a name ("@Ana Ri"), insertion at the start, middle and end of the text, an old handle counting as mentioned, and the 3-agent cut.
  - Done: `lib/mention-trigger.ts` already held the document editor's `@` rules, so the plain-text helpers (`textMentionQuery`, `insertTextMention`, `mentionedAgentIds`, `offeredMentions`) were added beside them and their cases to `tests/mention-trigger.test.ts` (passes).
- [x] 1.2 Write `components/mention-field.tsx` (design §1, §4, §5): renders a `<textarea>` (`multiline`) or `<input>` with the floating list; fetches `/api/threads/mentions?page=&row=&q=` 150 ms after typing, aborting the previous request; groups Agents then People with headings, agent icon and handle, person initials, "@old renamed to @new", and the e-mail only when two listed people share a name; leaves out agents already mentioned and all agents once 3 are; "No person or agent matches …"; ↑/↓, Enter/Tab, click, Esc (stops the event so the panel stays open); combobox ARIA; list above the field, below when there is no room; options at least 44 px high on touch screens. Styles extend `.comment-mention-picker` in `app/globals.css`, light and dark. All strings in every locale (`t()`). Verify: `npm run typecheck`, the i18n and fr-style tests pass, and a component test (or the browser spec of 2.3) covers opening, narrowing, keys, Esc and picking.
  - Done: typecheck, `tests/i18n.test.ts`, `tests/fr-style.test.ts` and the component test `tests/mention-field.test.ts` (happy-dom) pass locally.

## 2. Use it in the three comment boxes

- [ ] 2.1 Replace the page comment `<textarea>` in `components/workspace-app.tsx` with `MentionField multiline` (page ID, no row). Enter picks while the list is open; Cmd/Ctrl+Enter still posts; a refused post still brings the text back. Verify: the browser spec of 2.3 posts a page comment with a picked person and a picked agent.
  - Implemented (`components/workspace-app.tsx`). Not ticked: the verification is the browser spec of 2.3, which runs in CI (not run on this machine).
- [ ] 2.2 Replace the record panel `<input>` in `components/database-view.tsx` and the feed card `<input>` in `components/database-feed.tsx` with `MentionField` (page and record ID); keep `maxLength={5000}` and Enter posting when the list is closed. Verify: the browser spec of 2.3 picks a person in a record comment, and the existing database-feed and record-panel tests pass.
  - Implemented (`components/database-view.tsx`, `components/database-feed.tsx`, the feed now gets the database's `pageId`; the record panel field gains `maxLength={5000}`). `tests/database-feed.test.ts` and `tests/record-pages.test.ts` pass locally; not ticked until the browser spec of 2.3 passes in CI.
- [ ] 2.3 Browser spec `tests/browser/comment-mentions.spec.ts` (desktop) against the fake personal-agents of `agents.spec.ts`: type "@" in a page comment and see Agents and People; narrow with "@rel"; an agent with mentions off is absent; pick with ↓ + Enter and with a click; Esc keeps the text; three agents leave only people; post, and the picked person gets a mention notification and the agent replies in the thread; a record comment offers only people who may read the record. Verify: the spec passes, together with `agents.spec.ts` and `inline-comments.spec.ts`.
  - Written: `tests/browser/comment-mentions.spec.ts` (desktop). Not run locally (no Playwright or `next build` on this machine); its verification, with `agents.spec.ts` and `inline-comments.spec.ts`, runs in CI.
- [x] 2.4 Server checks without server changes: a db test posts a plain comment with an inserted `@Full Name` and `@handle` and checks one mention notification for the person and one queued agent job (spec "A picked person is notified", "A picked agent is mentioned"). Verify: the test passes on SQLite and PostgreSQL.
  - Done: a test in `tests/agents-mentions.test.ts` takes the picks from `inlineMentionCandidates`, inserts them with `insertTextMention` and posts the comment. Passes on SQLite locally; PostgreSQL is left to CI.
- [x] 2.5 Help: a short section on the `@` list in the comments help page (en, de) and Ask AI's help index (`lib/ai/help-docs.json`), and a line in the release notes. Verify: the ai-help test passes.
  - Done: the section "Mention list in comments" / "Erwähnungsliste in Kommentaren" for the docs page "Collaboration and comments" is in `help/collaboration.{en,de}.md` of this change (the docs live in flowplan-docs), added to `lib/ai/help-docs.json` after "Page comments", with an Ask AI test in `tests/ai-help.test.ts`; release note in `release-notes/0.12.0.json`. `tests/ai-help.test.ts` and `tests/release-notes.test.ts` pass.

## 3. Integration checks

- [ ] 3.1 Rebuild the :3001 preview (podman at 4 GB: stop the other containers during the build, build with `--build-arg FLOWPLAN_SKIP_TYPECHECK=1`, and raise memory only with the user's OK) and try the prototype's flow by hand as smoke@example.test; start the full test workflow on GitHub for the branch. Verify: the flow matches the spec on :3001, and the GitHub run passes or its failures are listed against the earlier baseline.

## Workflow follow-up

- Land after `add-agents` (this branch starts from `add-agents-impl`); rebase onto it if it changes first.
- Archive the change after review.
