# Design

## Context

See proposal.md for the motivation and the prototype. The requirements are in `specs/agents/*`. What already exists and shapes the approach:

- **AI providers** (`lib/ai/providers.ts`) put four formats (Anthropic, OpenAI-compatible, Gemini, Ollama) behind `streamChat`, `complete` and `embed`. They exchange **text only**: `ChatMessage` is `{role, content, images?}`, with no tool calls. AI actions (`lib/ai/actions.ts`) get around this by asking for one JSON object and checking it twice (propose, then run).
- **Every AI request** goes through `lib/ai/run.ts`, which counts tokens against the quotas (`lib/ai/quota.ts`). Settings and features come from `resolveAi` (`lib/ai/resolve.ts`, `lib/ai/features.ts`).
- **The AI read filter** `aiFilter` (`lib/ai/access.ts`) removes pages locked for AI, private records, PIN journals and the person's own AI rules. Ask AI (`lib/ai/ask.ts`) uses it before any text reaches a model.
- **The MCP server** (`lib/mcp.ts`) defines about 40 tools as `{name, description, input: zod, write, ai?, destructive?, openWorld?, thirdParty?, run(user, args)}`. Every write goes through `command()` in `lib/api.ts`, which applies permissions, versions, notifications, audit entries and the live signal. Answers with other people's content are already marked as data (`CONTENT_NOTE`, random boundaries). Module gating happens by tool name (`lib/instance-modules.ts`).
- **Workflows** (`lib/workflows/`) are a page kind with a durable step queue (lease, fencing, cluster bus), schedules with dedupe (`schedules.ts`), "run as the activating person" rules (`runner.ts`), an approval node, AI nodes (`nodes/ai.ts`), MCP tools (`mcp-tools.ts`) and retention (`retention.ts`).
- **Skills** (`lib/skills.ts`) already implement drafts for saves made with API tokens, versions, access lists and slash names.
- **Storage** is SQLite or PostgreSQL through `lib/db.ts`. Tables are created in `migrate()` with `SCHEMA_VERSION` (now 123), and mirrored in `lib/db-driver/postgres-schema.json`.
- **Page kinds** are a union in `lib/types.ts` (`document | database | whiteboard | journal | dashboard | notebook | workflow`). About 30 files in `lib/` and `components/` switch on it (export, search index, sharing, archive, offline, bootstrap, new-page dialog, home widgets …).
- **personal-agents** (separate repository `oDevFagundes/personal-agents`, change `add-agent-runtime`) runs the agent loop on the Vercel AI SDK and holds the model provider keys. Its specs `runtime-api`, `run-execution` and `network-boundary` are the contract for starting runs and following their events. It reaches Flowplan only through the MCP endpoint with a run token, and is reachable only on Coolify's internal `coolify` network.
- **The app** runs on the repository's own Next.js version, whose APIs differ from the public one. `AGENTS.md` requires reading `node_modules/next/dist/docs/` before writing routes or components.

## Goals / Non-Goals

**Goals:**
- One tool catalogue for outside clients (MCP) and agents inside Flowplan, so a tool is written, permission-checked and tested once.
- Execution in personal-agents: Flowplan keeps setup, tools, permissions, suggestions, conversations and triggers; the loop and the model calls run there.
- An agent can never do more than the person it acts for, its context and its tool modes allow, whatever the model writes.
- Reuse the workflow queue, schedules and retention for background runs instead of building a second job system.
- Ship in three phases that are each useful on their own (see tasks.md).

**Non-Goals:**
- Agents that talk to each other or hand work to other agents.
- Running the agent loop or calling model providers for agents inside Flowplan.
- Memory across conversations beyond what the person can see on the Chat tab (no hidden long-term memory).
- Training or fine-tuning; files or code execution in a sandbox; browsing the web.
- Calling outside MCP servers ("Connected services" in the prototype) in this change. Setup shows the group as "Coming later". It needs its own security review (credentials, SSRF, outside data).
- Agents in the mobile and desktop apps beyond what the web view gives them.

## Decisions

### 1. Agent as a page kind, configuration in its own table
`PageKind` gains `"agent"`. The page row carries title, icon, tree position, sharing and trash as for every page. The setup lives in an `agents` table keyed by `page_id`, as workflows keep theirs next to their page.

```
agents(page_id PK → pages CASCADE, workspace_id, handle UNIQUE per workspace,
       description, instructions TEXT, context JSON {mode, pageIds[], spaceIds[]},
       model TEXT NULL, step_limit INT, tools JSON {group: 'off'|'ask'|'allowed'},
       triggers JSON {chat, mention, schedule:{cron,tz,task}|null, workflow, mcp},
       access JSON {mode, keys[]}, status 'draft'|'active'|'paused',
       owner_id, version INT, updated_at, updated_by, updated_via 'browser'|'token')
agent_versions(page_id, version, snapshot JSON, saved_by, saved_via, saved_at)
agent_conversations(id, page_id, user_id, title, created_at, updated_at)
agent_messages(id, conversation_id, role, content, run_id NULL, created_at)
agent_runs(id, page_id, conversation_id NULL, trigger 'chat'|'mention'|'ask'|'schedule'|'workflow'|'mcp',
           acting_user_id, model, status 'running'|'done'|'stopped'|'limit'|'error',
           tokens_in, tokens_out, started_at, finished_at, error)
agent_steps(run_id, n, tool, input JSON, result TEXT (capped), mode 'read'|'ask'|'allowed',
            outcome 'ok'|'refused'|'suggested'|'applied'|'error', ms)
agent_suggestions(id, run_id, step_n, tool, input JSON, preview JSON, state 'open'|'applied'|'discarded'|'failed',
                  decided_by, decided_at)
agent_handle_history(workspace_id, handle, page_id → pages CASCADE, released_at)   -- old handles, reserved 90 days
```
Every table is in `migrate()` and `postgres-schema.json`, with `SCHEMA_VERSION` raised. Every row cascades with its page, so move, trash, restore and archive work as for other kinds.

*Alternative:* store the setup in the page's Yjs document, like a workflow draft. Rejected: an agent has no canvas, and plain columns are simpler to check and to index (handle uniqueness).
*Alternative:* agents as a setting of the space instead of a page. Rejected: pages already give sharing, tree position, trash and links for free, and the prototype puts agents in the tree.

### 2. One tool catalogue for MCP and agents
The tool definitions move from `lib/mcp.ts` into `lib/tools/catalog.ts`. `lib/mcp.ts` keeps the MCP protocol (JSON-RPC, listing, prompts) and reads the catalogue. Each tool gains two fields: `group` (`read` | `records` | `pages` | `comments` | `tests` | `workflows`) and `preview(user, args)` for change tools, which describes the change without making it, in the shape AI actions already show. The MCP handler builds a run token's tool list from the same catalogue (decision 4).

*Alternative:* a separate tool set for agents. Rejected: it doubles permission code, and the two would drift apart.

### 3. Execution in personal-agents
The loop runs in personal-agents, a separate internal app built on the Vercel AI SDK. It holds the provider keys and talks to Gemini, Anthropic and OpenAI-compatible servers (Ollama). Flowplan's `lib/ai/providers.ts` is not changed for agents. For each run, Flowplan sends the agent's setup (instructions, model, step limit), the conversation and a context description to `POST /runs` with a run token (decision 13), and follows the run's events (decision 14). The model choice in Setup lists the runtime's `GET /models`.

*Alternative:* native tool calling in Flowplan's four provider formats and the loop in `lib/agents/loop.ts`. Rejected: it ties model calls, keys, long streams and token costs to the web app, and the provider work was the largest part of the plan. The runtime gets tool calling from the SDK.
*Alternative:* a JSON protocol for models without tool calling. Dropped: models without tool calling are left out of `GET /models`.

### 4. The guard in the MCP handler, keyed by the run token
Flowplan leads the tools: every check happens in Flowplan's MCP handler when a request carries a run token. The runtime only gets what Flowplan offers.
1. `tools/list` returns only the tools of the agent's enabled groups that the module, the acting person's rights, the token scope and the trigger allow. Off groups are missing.
2. `tools/call` checks again: the tool is in that list, the arguments pass the tool's zod schema, and every page or record ID lies inside the agent's context (`lib/agents/scope.ts`). Search and query results are filtered to the context.
3. By mode: Read or Allowed → `run(actingUser, args)`. Ask first → `preview(actingUser, args)`, stored as an `agent_suggestions` row. The result tells the model the change waits for the person and carries `structuredContent.flowplanSuggestion = { id, summary }`, which the runtime turns into a `suggestion` event.
4. Results pass `aiFilter`, are wrapped with `CONTENT_NOTE` and the random boundary, and are capped at 20,000 characters.
5. Flowplan records every call it served as an `agent_steps` row (tool, input, mode, outcome, the IDs of the items it returned). This record, not the runtime's events, is the source for the Activity tab, the audit entry, citation checks and the mention-visibility check.

The step limit, the time limit and Stop are enforced by the runtime. Flowplan refuses every call after the run token is revoked, so a stopped run can't keep acting.

### 5. Whose rights
`actingUser` is the person in the conversation for chat, mentions, Ask AI and MCP (with the token's scope, so a read token makes change groups Off). For schedules it is the agent's owner, and for workflow steps the person the workflow runs as. Both are loaded fresh through the workflow runner's rules (no session, no admin rights, no demo, PIN journals closed). The run token carries `actingUser` (decision 13), and every tool call runs with it through the catalogue, so the existing permission checks apply. The agent never has rights of its own.

### 6. Applying suggestions
`agent.suggestion.apply` (on `/api/command`) loads the suggestion, checks that the deciding person is the run's acting person (or an editor of the agent, for unattended runs), runs the tool again with its stored arguments as that person through `command()`, and records `applied` or `failed` with the reason. It never trusts the stored preview. This is the same "check again on run" rule as AI actions.

### 7. Chat transport
`POST /api/agents/{pageId}/chat` (in `app/api/[...path]/handler.ts`, following the repository's Next.js docs) checks access, the AI switches, quotas and limits, records the message and the run, mints the run token and starts the run on personal-agents (decision 14). It answers with server-sent events: `step`, `text`, `suggestion`, `done`, `error`, relayed by the run follower. The run continues if the browser disconnects, and the browser reattaches with `GET …/runs/{id}/events`, served from the follower or the stored run. When a conversation changes, the existing workspace live signal (`pagesChanged`) refreshes other tabs. A run's follower is held by the instance that started it; other instances and tabs read the stored run.

### 8. Background runs on the workflow queue
Scheduled runs, mention replies and the workflow step are enqueued as a new step kind `agent.run` on the workflow queue (`lib/workflows/queue.ts`). The step mints the run token, starts the run on personal-agents and follows its events until `done`. A worker that loses its lease resumes the events with `Last-Event-ID` instead of starting again; the `runId` makes the start idempotent on the runtime. This brings leases, retries for transient errors, the shutdown budget and cluster wakeups. Schedules reuse `latestSlot()` and the dedupe keys of `lib/workflows/schedules.ts`, so a missed slot runs once and a slot never runs twice. Retention adds agent runs to `lib/workflows/retention.ts` with `FLOWPLAN_AGENT_RUN_DAYS` (default 90).

The queue's own rows belong to workflow runs (`workflow_steps` joins `workflow_runs` and `workflows`), and an agent page has neither, so an `agent.run` is a row of its own table `agent_jobs` (schema 125) with the same lease, fencing token, backoff, sweeper and shutdown hand-back, claimed in the same pump while the `agents` module is on (also with workflows off), with workers of its own (`FLOWPLAN_AGENT_WORKERS`, default 4): a run mostly waits on personal-agents. The job's `run_id` is fixed when it is queued, in the same insert as its dedupe key; every attempt records the run with that id and calls `POST /runs` with it, so a retry gets 200 for the run the runtime knows. While following, the worker stores the last event id and the answer so far with its lease, and the next worker resumes from there with `Last-Event-ID`. personal-agents keeps an event stream open after a run's last event, so a resumed job asks the run's status first and reads an ended run only briefly. A background run's task and answer are kept as a conversation of the person it runs as, so the Chat tab and Activity show them like any other run.

Schedules are stored as a cron expression with a time zone and the task (`triggers.schedule = { cron, tz, task }`); Setup offers daily, weekdays and weekly as presets written as cron expressions. `latestCronSlot()` beside `latestSlot()` in `lib/automation-schedule.ts` finds the latest time since the agent's last save (so a schedule saved after today's time first runs the next day, and slots from before an activation are not made up), keyed like `latestSlot()` (`2026-12-02T08:00`) in `automation_runs`. The owner is checked when the slot is queued and again before the run starts; an owner who lost edit access pauses the agent (a version saved by nobody) and the space's owners are notified. Whoever activates the agent again becomes its owner.

### 9. Triggers
- **Mentions:** Flowplan has two kinds of comments, and agents can be mentioned in both:
  - *Text comments* (`inline_threads`, `inline_messages`: comments on a passage of a document or a record's text) have the mention list. It gains active agents with the mentions trigger on that the person may use and whose context holds the page. An agent mention is a mention node like a person mention (`lib/comment-content.ts`) with `agentId` (the agent's page ID) and the label as typed; it is shown with the agent's current name and handle, and a deleted agent shows as `@handle (deleted)`.
  - *Page and record comments* (`comments`: the comment panel of a page and of a record) are plain text without a mention list. `@handle` in the text mentions the agent with that handle (a reserved old handle as well), like "@Name" mentions a person (`commentTextMentions`).
  When a comment with agent mentions is saved, each agent is checked (mentions trigger, active, the person may use it, the page inside its context, the message limit per hour), and one `agent.run` job is queued per agent that passes (decision 8), at most 3 per comment, with the dedupe key `mention:<comment>:<version>:<agent>`. The save answers with the outcome per agent, so the person sees why one did not start; the comment is saved even when every agent is refused. The worker checks the person and the agent again before the run starts. The task is the comment; the thread (earlier messages, the passage) is passed as data framed like tool results, never as instructions.
  - **The reply:** a comment or message of the person marked as written by the agent (`comments.agent_page_id`, `inline_messages.agent_page_id`), shown as "<agent> for <person>". Its text is not stored in the comment: the comment's body stays empty and the answer is kept in `agent_replies(id, run_id UNIQUE, agent_page_id, acting_user_id, page_id, row_id, kind 'comment'|'inline', item_id, answer, private, sources, created_at)`. So search, exports, issue sync, webhooks, workflow comment events and notifications never carry it; the reply raises no webhook and no comment event. It is posted once per run (the unique `run_id`), when the job ends with the run done; then the open pages and editors are signalled.
  - **Who sees the reply:** after the run, everything it read (`agent_steps.returned`: pages and records; skills it loaded) is compared with everyone who can read the thread's page and record (members and guests of the workspace, using `mayHear` with the existing rights functions). A step that read something without a page or record ID (a tool result not tied to a page) counts as not visible to everyone. The answer is posted in the thread only when all of it is visible to all of them. Otherwise the answer stays in the person's conversation with the agent (the run's conversation, on the Chat tab), the person is notified, and the thread gets a note without content ("Answered <person> privately"). The sources are stored with the reply and checked again for each viewer when the thread is read: someone who can read the thread but not a source (for example a reader added after the run) sees only the note. Comments need no new visibility model.
  - **Suggestions:** Ask-first suggestions of a mention run are shown under the reply only to the person who mentioned the agent; others see the reply text alone.
  - **No agent chains:** the mention handler skips comments with `agent_page_id` set, and agent replies are stored as text, never with mention nodes, so a handle in them stays plain text.
  - **Edits:** only text comments can be edited. Saving an edited message answers with the agents it mentions; for each, the editor is asked "Send to <agent> again?". Confirming calls `agent.mention.resend` (the author, the message's current version), which queues a new run with the new version in its dedupe key. Earlier replies stay. Nothing runs without the confirmation.
  - **Handles:** the handle follows the agent's name (decision 15). When a rename changes the handle of an active or paused agent, the old handle stays in `agent_handle_history(workspace_id, handle, page_id, released_at)` for 90 days. Saves check both tables for uniqueness, and the mention list resolves old handles to "renamed to @new". Names in mention nodes and replies are resolved when they are read.
- **Ask AI panel:** an agent picker ("Who answers?") beside the scope picker in `components/ai-ask.tsx`, filled by `GET /api/agents?page=<open page>`: active agents with the chat trigger on that the person may use and whose context holds the open page (also readable by the AI). The answer also says `workspaceHasAgents`: whether the workspace has any active agent with chat on that the person may use; when the list is empty but this is true, the panel keeps the control with a short note that no agent works on this page and where its context is set, otherwise it shows nothing. When an agent is picked, the panel talks to the agent's chat route instead of `/api/ai/ask`, with `{via: "ask", openPageId}`: the run is recorded with the trigger `ask`, the open page is checked against the context again and named in the run's context description. The conversation is an ordinary conversation of the person, so it is the one on the agent's Chat tab; the panel shows the answer and its steps, links to that conversation for the suggestions, and Stop stops the run on the server.
- **Workflow step:** a node `ai.agent` in `lib/workflows/catalog.ts` and `nodes/ai.ts` with the inputs agent and task (placeholders allowed, their values framed as data), and the outputs answer, suggestions, changes and the run's id. The agent must be active, have the workflow trigger on and be usable by the person the workflow runs as (validation before activation, checked again before the run starts). The step queues an `agent_jobs` job with the trigger `workflow` (decision 8), its source naming the step and whether the workflow run is a test, in the same transaction as the step starts waiting (like an approval); the job's end wakes the step, which then reads the run (a poll every 5 minutes as a fallback, at most 2 hours). Test runs force Ask first: for a job marked as a test, the MCP guard treats every Allowed change tool as Ask first, read from the job (no column on the run token), so the run changes nothing and notifies nobody. A dry run without outside access only reports the task it would send.
- **MCP:** a prompt per active agent with the MCP trigger on (`/mcp__flowplan__<handle>`), the tools `ask_agent`, `list_agents` and `get_agent_run`, and `save_agent` (always Draft, like `save_skill`). `ask_agent` starts a run with the trigger `mcp` as the token's person in a conversation of theirs (so it shows on the Chat tab), follows it and waits up to 60 seconds for the answer; a longer run answers with its run ID and status `running`, and `get_agent_run` reads it later. Any token other than a write token mints a read run token, so change groups are Off. `ask_agent` is a read tool (read tokens may ask), but it runs a model, so like every AI feature it needs the token permission "AI and transcription" (lib/ai/token-access.ts); the person's AI switches and quota for agents apply as in the chat. Without that permission the tool and the agent prompts are not listed. The prompt is named after the handle; when a built-in prompt or a skill already has that name, or two of the person's workspaces have an agent with the same handle, the first one wins (built-ins, skills, then agents by workspace and name) and `list_agents` shows the others without a prompt name. All four tools have no tool group, so agents never get them.

### 10. Drafts and activation from API tokens
These are the same rules as skills (`skills/mcp-skill-management`): a save with `updated_via = 'token'` forces `draft`, and only a browser session can set `active`. This stops a model that read injected text from rewriting an active agent's instructions for other people.

### 11. Module, features and quotas
A new feature module `agents` (`lib/feature-modules.ts`, `lib/instance-modules.ts` map `agent.` commands and `*_agent*` tools). The AI feature list (`lib/ai/features.ts`) gains `agents`, so administrators and people can switch it off like other AI features. Limits: 60 messages per person per hour per agent, and one running turn per conversation (`lib/action-limits.ts`), on top of the token quotas. Quotas are checked before a run starts, and the tokens in the runtime's `done` event are counted through `lib/ai/quota.ts`, so agents share the quota with the other AI features.

### 12. User interface
`components/agent/` holds `agent-page.tsx` (header, tabs, routing `#chat|#setup|#activity`), `agent-chat.tsx` (thread, step list, suggestion card, composer, stop button), `agent-setup.tsx` (sections as in the prototype, using the existing `components/select.tsx`, settings UI and switches), and `agent-activity.tsx` (totals, runs table, run detail drawer). Icons are Phosphor regular (`Robot` for the kind). Styles go in `app/globals.css` with the existing tokens. Strings are added to every locale in `locales/`, and German errors with their English text to `lib/i18n-errors.ts`.

### 13. Run tokens
For each run Flowplan mints a random token (`fprun_…`) and stores only its hash in `agent_run_tokens(token_hash PK, run_id, page_id, agent_version, acting_user_id, scope 'read'|'write', expires_at, revoked_at)`. It names the acting person (decision 5), the agent and its version (so modes and context stay those of the run's start), and the scope (an MCP read token makes change groups Off). It lives until the run ends and at most 15 minutes, and is revoked when Flowplan sees `done` or stops the run. The MCP handler accepts it next to personal API tokens and Keycloak tokens, never with admin rights, and only on requests that reach Flowplan directly on the internal network: a request that came through Traefik with a run token is refused, so a leaked run token is useless from the internet. Next.js fills `X-Forwarded-For`/`-Host` on every request itself, so those headers prove nothing; a request counts as proxied when its (forwarded) host is `APP_URL`'s host or it carries Traefik's `X-Forwarded-Server` or `X-Real-Ip`. Schedules and workflow steps mint one when they start the run, acting as the owner or the workflow's person.

### 14. Connection to personal-agents
`lib/agents/runtime.ts` is the client for the runtime API: `models()`, `startRun()`, `events(runId, after)`, `stop(runId)`, configured with `AGENTS_URL` (on the server `http://personal-agents:8080`) and `AGENTS_SERVICE_TOKEN` (later Keycloak client credentials). Flowplan joins Coolify's `coolify` network so both apps reach each other by service name; personal-agents calls `http://flowplan:3000/api/mcp`. A run follower (`lib/agents/follower.ts`) consumes a run's events, writes the answer to `agent_messages`, updates `agent_runs` (status, tokens), revokes the run token at `done`, and passes events to open browser streams; it resumes with `Last-Event-ID` after a disconnect. When storing the answer, links to pages or records the run did not return (decision 4, step 5) are removed. A contract test runs the client against a fake runtime that follows personal-agents' `add-agent-runtime` specs.

### 15. The handle follows the name
The name is the page title and stays free text. The handle is never edited on its own: `handleFrom(name)` in `lib/agents/handle.ts` (no database import, so Setup shows it live) makes it from the name – lowercase; ä/ö/ü/ß to ae/oe/ue/ss and other accents dropped through NFKD; every character outside a–z and 0–9 (spaces and underscores included) a hyphen; repeated and outer hyphens dropped; at most 40 characters, cut at a hyphen where possible and keeping a trailing number, so "New agent 2" stays `@new-agent-2`. A name whose handle has fewer than 2 characters is refused.

Every write of an agent's title goes through one function in `lib/agents/store.ts`: Setup save, restoring a version, `page.update` with a title (page header, page tree, `PATCH`/`/api/command`, MCP `update_page`) and later `save_agent`. It derives the handle, refuses a taken or reserved one with 409 (no `-2` suffixes on a rename), keeps a version and writes the title. A rename through `page.update` keeps the agent's status: it changes no instructions, so decision 10 does not apply, and a rename from an API client should not take an active agent offline. `handle` is no longer an input of `agent.update`; like other unknown fields of a command it is ignored.

Creating is the one place that numbers: the default name ("New agent", when none is typed), a duplicate and an imported agent take the next free number on name and handle together ("New agent 2", `@new-agent-2`). A typed name whose handle is taken is refused like a rename.

The old handle is reserved for 90 days only when the agent is active or paused: a draft that was never activated was never offered for mentions or over MCP. Titles are saved on blur (page header, tree) or with Save (Setup), so typing makes no intermediate saves; still, a handle the agent held for less than 10 minutes (read from its versions, no new column) is not reserved, so a quick correction of a name reserves nothing.

*Alternative:* a handle edited separately from the name (the first plan). Rejected: two names for one agent confuse people in mentions and in the MCP prompt list, and nobody keeps them in step. Existing agents whose handle does not match their name realign on their next rename; there is no migration, as only local test data exists.

## Risks / Trade-offs

- **[Prompt injection through workspace content]** → content is framed as data, the tools and modes cannot be changed from inside a run, Ask first is the default for change groups, unattended runs never apply Ask-first changes, and saves made with API tokens stay drafts.
- **[Data reaching a model the admin did not expect]** → every tool result passes `aiFilter` and the context scope in Flowplan's MCP handler before it leaves Flowplan, the AI switches of the instance and the person apply before a run starts, and only models the runtime lists can be chosen.
- **[Cost: several model calls per answer]** → step limits, per-agent rate limits, the existing token quotas, and token totals on the Activity tab so teams see what an agent costs.
- **[personal-agents is down or slow]** → starting a run is refused with "agents are unavailable" and nothing is recorded as started; a run that sends no `done` within its time limit plus a margin is marked failed and its run token revoked.
- **[Contract drift between the two repositories]** → personal-agents' specs own the runtime API, this change's `agents/agent-runtime` spec owns run tokens and MCP behavior for them; each side has a contract test against a fake of the other.
- **[A leaked run token]** → stored hashed, bound to one run, person, agent version and scope, valid 15 minutes at most and revoked at `done`; it is refused on requests that came through the public proxy, and never carries admin rights.
- **[Large refactor of `lib/mcp.ts`]** → move the definitions first without changing behavior (phase 1, task 2.1), with the existing MCP tests as the safety net before agents use the catalogue.
- **[Adding a page kind touches about 30 files]** → a checklist task that goes through every `PageKind` switch, and a test that fails when a switch has no case for `agent`.
- **[A mention reply shows content to people who can't see it]** → the reply is posted in the thread only when everything the run read is visible to everyone who can read the thread; otherwise the answer goes privately to the person who mentioned the agent.
- **[Mentions trigger runaway runs]** → agent-written text never starts a run, at most 3 agents per comment, and edits ask before running again.
- **[Long runs hold a request open]** → server-side runs with reattach. Background triggers use the queue, never a request.

## Migration Plan

- The tables are additive (new tables only), with `SCHEMA_VERSION` raised and `postgres-schema.json` regenerated. Existing data is untouched.
- personal-agents is deployed first. Without `AGENTS_URL`, the `agents` module can't be switched on.
- The `agents` module is off by default on existing instances for the first release, and on for new installations. Administrators switch it on under Administration → Modules.
- Rollback: switch the module off. Agent pages stay, read only. Downgrading the app keeps the tables unused, and older versions ignore unknown page kinds in the tree the same way they ignore other unknown kinds (task 1.3 verifies this).

## Open Questions

- Should the Activity tab let an editor read the full text of other people's conversations, or only steps and outcomes? The spec allows editors to see runs. A stricter privacy option can be added later as a setting without changing the design.
- The default model per agent: the instance default, or a cheaper "fast" model when the administration has set one. This is a default value only.
- **Autonomous agents (wanted, later change).** The maintainer wants agents to become autonomous: an identity of their own that keeps working when people leave, instead of always running as a person (their owner, or whoever triggered the run). This change keeps runs tied to a person; after phase 3, a follow-up change designs the agent's own identity. It has to settle: how rights are granted to the agent (spaces, pages, private records); how an answer avoids showing a person what they may not read through the agent (today the run only sees what the person sees, and the mention-reply check of §9 relies on it); whom actions are recorded under and whose AI quota is used; and what happens to run tokens, mentions and the MCP tools. A first step can be letting a space owner make a service account the owner of shared agents.
