# Tasks

The agent loop runs in personal-agents (repository `oDevFagundes/personal-agents`, change `add-agent-runtime`); this change builds Flowplan's side (design §3, §4, §13, §14). Three phases, each shippable on its own: **Phase 1** (groups 1–7) is agents on their own page with chat, setup and activity. **Phase 2** (groups 8–11) adds background runs and the other triggers. **Phase 3** (group 12) offers agents over MCP. Group 13 checks everything together.

## 1. Page kind, storage and module (phase 1)

- [ ] 1.1 Add the tables `agents`, `agent_versions`, `agent_conversations`, `agent_messages`, `agent_runs`, `agent_steps`, `agent_suggestions`, `agent_handle_history` and `agent_run_tokens` to `migrate()` in `lib/db.ts` and to `lib/db-driver/postgres-schema.json`, and raise `SCHEMA_VERSION` (design §1). Verify: `npm run test:db` and the schema-file test pass on SQLite and PostgreSQL, and deleting a page removes its agent rows.
- [ ] 1.2 Add `"agent"` to `PageKind` and go through every switch on page kinds (about 30 files: export, search index, sharing, archive, offline queue, bootstrap, page tree, seed, marketplace check, home widgets, new-page dialog …). Agents are left out of Markdown export, publication and templates; they move, trash, restore, archive and duplicate (as Draft, without conversations) like workflows. Verify: a new unit test lists every `PageKind` switch and fails when one has no `agent` case; tests for trash, restore, archive and duplicate pass for an agent.
- [ ] 1.3 Add the feature module `agents` (`lib/feature-modules.ts`, `lib/instance-modules.ts` for `agent.` commands and `*agent*` tools) and the AI feature `agents` in `lib/ai/features.ts`; off by default on existing instances. Check that an older build ignores agent pages in the tree. Verify: tests with the module off refuse commands and hide the kind from the New menu; an agent page opens read only with the note.
- [ ] 1.4 Commands `agent.create`, `agent.update`, `agent.activate`, `agent.pause`, `agent.restoreVersion` in `lib/agents/store.ts` behind `/api/command`, with validation (name, handle unique per workspace, instructions ≤ 20,000, context inside the workspace, step limit 5/10/25), versions on every save, and API-token saves forced to Draft (design §10). Add them to `lib/openapi.ts` and both SDKs. Verify: `tests/agents.test.ts` covers the spec scenarios of `agent-pages` (create, reader refused, handle taken, other workspace refused, restore version, MCP save to Draft, pause).
- [ ] 1.5 Make the handle follow the name (design §15): `handleFrom` in `lib/agents/handle.ts`; one function in `lib/agents/store.ts` for every title write of an agent page (Setup save, version restore, `page.update`, MCP `update_page`) that derives the handle and refuses a taken or too-short one; numbered name and handle only for the default name, duplicates and imports; reserve the old handle for 90 days only for active or paused agents held at least 10 minutes; drop `handle` from the `agent.update` input, `lib/openapi.ts` and both SDKs; show the handle read only in Setup, live under the name, with the rename warning; German errors with English text in `lib/i18n-errors.ts`. Verify: unit tests for `handleFrom` (umlauts, accents, underscores, emoji, length cut), renames through Setup and through the page title change the handle, taken and too-short names are refused, a draft rename reserves nothing, an active rename reserves the old handle and resolves it to "renamed to"; the browser spec sees the handle follow the name in Setup.

## 2. One tool catalogue (phase 1)

- [ ] 2.1 Move the tool definitions from `lib/mcp.ts` to `lib/tools/catalog.ts` without changing behavior; `lib/mcp.ts` keeps the protocol and reads the catalogue. Verify: every existing MCP test passes unchanged, and `tools/list` answers the same as before (snapshot test).
- [ ] 2.2 Add `group` to every tool and `preview(user, args)` to change tools (`create_record`, `update_record`, `create_page`, `append_to_page`, `update_page`, comments), returning what AI actions show without changing anything. Verify: unit tests call each preview and find no new version, record, page or notification; previews refuse what the run would refuse (rights, field permissions, locked for AI).
- [ ] 2.3 Add a comment tool `add_comment` (page or record, Markdown) to the catalogue, so agents and MCP clients can comment. Verify: tests add a comment with a write token, are refused with a read token, and see the comment's notifications.

## 3. Connection to personal-agents (phase 1)

- [ ] 3.1 Write `lib/agents/runtime.ts`, the client for personal-agents' runtime API (`models`, `startRun`, `events` with `Last-Event-ID`, `stop`), configured with `AGENTS_URL` and `AGENTS_SERVICE_TOKEN`; the `agents` module can't be switched on without `AGENTS_URL` (design §14). Verify: a contract test against a fake runtime that follows personal-agents' `runtime-api` spec covers start, an idempotent retry, resuming after event n, stop, a refused model (422), too many runs (429) and an unreachable runtime.
- [ ] 3.2 Add run tokens (design §13): mint, store hashed in `agent_run_tokens`, expire after 15 minutes, revoke at `done` and on Stop; accept them in `app/api/mcp/handler.ts` next to API and Keycloak tokens, never with admin rights, and refuse them on requests that came through the public proxy. Verify: tests cover a valid token acting as the person, an expired and a revoked token, a token sent with `X-Forwarded-For`, and an MCP read token making change groups Off (spec `agent-runtime`).
- [ ] 3.3 Check the AI switches and quotas before starting a run, and count the tokens of the runtime's `done` event through `lib/ai/quota.ts`. Verify: a used-up quota refuses with no call to the runtime, and the tokens of a stopped run are counted.
- [ ] 3.4 Join the `coolify` network in `docker-compose.yml`, add `AGENTS_URL` and `AGENTS_SERVICE_TOKEN` to `.env.example` and the deploy docs. Verify: from the Flowplan container `http://personal-agents:8080/health` answers 200, and personal-agents reaches `http://flowplan:3000/api/mcp`.

## 4. Agent loop, scope and suggestions (phase 1)

- [ ] 4.1 Write `lib/agents/scope.ts`: whether a page or record lies inside an agent's context (whole space, selected pages with subpages, extra spaces), and a filter for search and query results. Verify: unit tests for each context mode, subpages, pages added later, and a page in another space.
- [ ] 4.2 Add the run-token guard to the MCP handler (design §4): `tools/list` per agent (groups and modes, module, rights, token scope, trigger); `tools/call` checks (listed tool, zod arguments, context scope); results through `aiFilter`, framed with `CONTENT_NOTE` and capped at 20,000 characters; every served call recorded in `agent_steps` with the IDs it returned. Write `lib/agents/follower.ts` (design §14), which stores the answer and removes links to items the run did not return. Verify: tests with run tokens cover the `agent-conversations` and `agent-runtime` scenarios at the MCP level: page the person may not read, locked for AI, page outside the context, injected instruction framed as data, Off group missing, revoked token refused, invented citation removed, and Activity steps taken from Flowplan's record.
- [ ] 4.3 Ask-first tools store `agent_suggestions` and return `structuredContent.flowplanSuggestion` (spec `agent-runtime`); add `agent.suggestion.apply` and `agent.suggestion.discard` (design §6), which run the tool again as the deciding person through `command()`. Allowed tools run directly and record an Undo (trash or restore version). Verify: tests apply two of three suggestions, refuse a suggestion whose target changed, refuse a person who is not the run's acting person, and undo an allowed change.
- [ ] 4.4 Load skills named in the instructions for the acting person only (`lib/skills.ts`). Verify: a test where the person has no access to the skill answers without it and records a step saying so.
- [ ] 4.5 Add limits: 60 messages per person per hour per agent and one running turn per conversation (`lib/action-limits.ts`). Verify: tests get 429 with a retry time on the 61st message and on a second message while one is running.

## 5. Chat route and Chat tab (phase 1)

- [ ] 5.1 Read the repository's Next.js docs in `node_modules/next/dist/docs/` for streaming route handlers, then add `POST /api/agents/{pageId}/chat` with server-sent events (`step`, `text`, `suggestion`, `done`, `error`) and `GET …/runs/{id}/events` to reattach. The route records the message and run, mints the run token, starts the run on personal-agents and relays events from the run follower (design §7, §14). Send the live signal when a conversation changes. Verify: a route test with the fake runtime reads the event stream to the end; a test disconnects mid-run and reattaches to get the rest; an unreachable runtime gives "agents are unavailable".
- [ ] 5.2 Build `components/agent/agent-page.tsx` (header with status, context, model and approval summary; tabs routed by `#chat|#setup|#activity`) and `agent-chat.tsx` (thread, collapsible step list, citations, suggestion card with pick/apply/discard, applied-changes list with Undo, composer with context chips, Stop, suggested prompts) following the prototype and `DESIGN.md`. Verify: a browser spec (`tests/browser/agents.spec.ts`) with the fake runtime sends a message, sees steps and the answer stream, applies a suggestion and sees the record in the database; the visual test covers light and dark.
- [ ] 5.3 Add the agent to the New menu and the sidebar with the robot icon and an active dot. Verify: the browser spec creates an agent from the New menu and finds it in the tree.
- [ ] 5.4 Write the help page "Agents" (en, de): creating one, instructions and skills, context, tools and modes, suggestions, who may use it, limits and cost. Add it to `lib/ai/help-docs.json` and the release notes. Verify: the help page renders and Ask AI answers "How do I create an agent?" from it.

## 6. Setup tab (phase 1)

- [ ] 6.1 Build `components/agent/agent-setup.tsx` with the sections Identity, Instructions, Context, Model, Tools (Off / Ask first / Allowed per group; read groups Off / Allowed; groups of switched-off modules hidden; "Connected services" shown as coming later), Where it works (only Chat active in phase 1), Who can use it, Save and Test in chat. Show the model warning when its provider is gone, and the "came from an API client" note on drafts. Verify: the browser spec changes tool modes and context, saves, reloads and sees them; a member outside the access list sees Setup read only and a disabled chat box.
- [ ] 6.2 Add version history to Setup (list, view, restore) and Activate / Pause. Verify: the browser spec restores a version and activates a draft.
- [ ] 6.3 Add strings for groups 5–7 to every locale and German errors with English text to `lib/i18n-errors.ts`. Verify: `npm run i18n` reports no missing keys and the i18n-errors test passes.

## 7. Activity tab, audit and retention (phase 1)

- [ ] 7.1 Record every run with trigger, acting person, model, steps, suggestions, changes, outcome and tokens, and add an audit entry `agent.run` per run. Verify: tests check the run rows and the audit entry for a chat turn.
- [ ] 7.2 Build `components/agent/agent-activity.tsx`: 30-day totals (conversations, changes applied, suggestions waiting, tokens), the runs table, and a run detail with each tool call's input and result, hiding results the viewer may not read. Verify: the browser spec opens a run as an editor; a test checks a hidden result for an editor without access to that page.
- [ ] 7.3 Add agent runs to retention (`lib/workflows/retention.ts`, `FLOWPLAN_AGENT_RUN_DAYS`, default 90) and document the variable. Verify: a retention test deletes a run older than the limit with its steps, and totals no longer count it.

## 8. Background runs and schedules (phase 2)

- [ ] 8.1 Add the step kind `agent.run` to the workflow queue (`lib/workflows/queue.ts`): mint the run token as the owner or the workflow's person through the runner's rules (`lib/workflows/runner.ts`), start the run on personal-agents and follow its events until `done`, resuming with `Last-Event-ID` after a lost lease (design §8); Ask-first tools leave suggestions waiting, and editors are notified. Verify: tests run a queued agent run as the owner, check that no Ask-first change is made, check the notification, and check that a lost lease resumes without a second run.
- [ ] 8.2 Add the schedule trigger (daily, weekdays, weekly, cron; time zone; task text) on `lib/workflows/schedules.ts` with `latestSlot()` and dedupe; pause the agent and notify the space's owners when the owner lost access. Verify: tests cover the morning summary, two missed days running once, a slot never running twice, and the owner losing access.
- [ ] 8.3 Enable the schedule section in Setup and document schedules in the help page. Verify: the browser spec sets a schedule and sees it on the agent's header.

## 9. Mentions in comments (phase 2)

- [ ] 9.1 Offer active agents the person may use in the comment mention list, stored by page ID; when a comment mentions agents (at most 3), check context and access for each, enqueue one reply per agent (group 8) with the thread as context, and post it as a comment of the person marked as written by the agent (`comments.agent_page_id` for page and record comments, `inline_messages.agent_page_id` for text comments; the answer itself in `agent_replies`, design §9). Skip comments written by agents and keep handles in their text plain. Verify: tests cover the reply in the thread, a page outside the context, a person who may not use the agent, two agents in one comment, a fourth agent refused, and an agent reply containing a handle that starts no run.
- [ ] 9.2 Check who may see a mention reply: compare everything the run read with the readers of the thread's page; post in the thread only when all of it is visible to all of them, otherwise send the answer to the person's agent conversation, notify them, and leave a note without content in the thread. Verify: tests cover a reply in the thread, a private answer with only the note in the thread, the notification, and a reader added to the page after the run who sees only the note.
- [ ] 9.3 After an edit to a text comment that mentions agents (page and record comments cannot be edited), ask the editor whether to send it to each agent again; on confirm, enqueue a new run with a new dedupe key. Verify: tests cover confirm (new reply, the old one stays) and decline (no run).
- [ ] 9.4 Handle renames: show mentions and replies with the agent's current name and handle, show "renamed to @new" in the mention list for the old handles that task 1.5 reserves in `agent_handle_history`, and show deleted agents as `@handle (deleted)`. Verify: tests cover a name change, a handle change with an old comment, a reserved handle refused for another agent, and a deleted agent.
- [ ] 9.5 Show agent replies in threads with the agent's name "for <person>" and their suggestions inline, only to the person who mentioned it. Document mentions, private answers and renames in the help page. Verify: the browser spec mentions an agent and sees the reply appear live.

## 10. Ask AI panel (phase 2)

- [ ] 10.1 Add an agent picker to `components/ai-ask.tsx` listing active agents whose context includes the open page; a picked agent talks through the agent's chat route, and the conversation appears on its Chat tab. Verify: the browser spec picks an agent in Ask AI and finds the conversation on the agent page.

## 11. Workflow step (phase 2)

- [ ] 11.1 Add the node `ai.agent` to `lib/workflows/catalog.ts` and `lib/workflows/nodes/ai.ts` (agent, task with placeholders; outputs answer, suggestions, changes), enqueued as `agent.run`; test runs force Ask first. Add it to the workflow help and the canvas palette. Verify: tests run a workflow after a test import that drafts defects, and a workflow test run makes no change even with Allowed tools.

## 12. Agents over MCP (phase 3)

- [ ] 12.1 Add MCP prompts per active agent with the MCP trigger on, and the tools `ask_agent`, `list_agents` and `get_agent_run`; a read token makes change groups Off. Verify: tests call `ask_agent` with a read token and see only read tools used; with the MCP trigger off the prompt is missing and `ask_agent` refuses.
- [ ] 12.2 Add `save_agent` (always Draft, audit entry from API token, like `save_skill`). Document both in the MCP help and OpenAPI. Verify: a test saves over MCP, finds the agent as Draft, and cannot activate it with a token.

## 13. Integration checks

- [ ] 13.1 Run `npm run typecheck`, `npm test`, `npm run test:db`, `npm run quality`, the browser and visual specs. Verify: all pass, except tests already failing before this change, which are noted.
- [ ] 13.2 End-to-end with Flowplan and personal-agents running locally (Gemini free tier or Ollama): create the "Release QA assistant" from the prototype in a space with a test plan, ask about the last run, apply a suggested defect, schedule a summary, mention it in a comment, and call it from Claude Code over MCP. Verify: each works as the specs describe, and the Activity tab shows every run with tokens.

## Workflow follow-up

- Archive `test-plans-automation` first if it is still open, then archive this change after review.
- Copy the help pages into the flowplan-docs repository (not in this checkout).
