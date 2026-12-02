# Proposal

## Why

Flowplan has AI in many places: Ask AI, AI actions, AI workflow steps, skills for outside clients and the MCP server. None of them lets a team keep an assistant of its own inside a space, with a name, standing instructions and a chosen set of tools. Today a team that wants "the QA assistant of the Complaints app" has to paste the same instructions into Ask AI every time, or connect an outside client over MCP. An agent page lets the team set this up once, share it with the space and see what it did.

The prototype (https://claude.ai/artifact/1NkmeGT7aqKGcDsrbXjs7Y) shows the intended screens: Chat, Setup and Activity tabs on a new page kind.

## What Changes

- **New page kind `agent`**, created from the New menu next to Document, Database, Test plan, Workflow and Whiteboard. It moves, shares, trashes, restores and archives like other pages. Its icon is a robot.
- **Setup tab.** Name (the mention handle is made from it and follows every rename), description, Markdown instructions (with version history and use of skills), context scope (whole space, selected pages, or more spaces), model (from the providers in Administration → AI), a step limit, tool modes (Off / Ask first / Allowed per tool group), triggers and who may use it.
- **Chat tab.** A conversation with the agent on its page. The agent calls tools in a loop (search, read pages, query databases, test-run reports …). Each tool call shows as a step. Answers cite their sources. Changes the agent wants to make show as suggestions that a person applies or discards, unless that tool is set to Allowed.
- **Activity tab.** Every conversation and run, with who started it, the tools it used, the outcome and the tokens. Each run keeps its tool calls with inputs and results, and lands in the audit log.
- **Permissions.** In chat the agent acts as the person talking to it, limited to its context scope. Pages locked for AI, private records and PIN journals stay out, as with Ask AI. On a schedule or in a workflow it acts as its owner, as workflows do.
- **Triggers beyond the page** (later phases): mentions in comments (`@release-qa`), a schedule, an "Ask agent" workflow step, offering the agent to outside clients over MCP, and the agent in the Ask AI panel.
- **Execution in personal-agents.** The agent loop and the model calls run in a separate internal app, personal-agents (repository `oDevFagundes/personal-agents`, change `add-agent-runtime`, built on the Vercel AI SDK). Flowplan leads: it keeps the setup, the tools (its MCP server), every permission check, suggestions, conversations, triggers and quotas, and gives the runtime a short-lived run token per run. The runtime has no public address; the two apps talk over Coolify's internal network.
- **Feature module `agents`**, so an administrator can switch agents off for the instance, like test plans and skills.
- **MCP.** Read tools to list agents and read their runs, and a draft-only save, following the rules of skills. An agent changed with an API token stays a draft until a person activates it.

## Capabilities

### New Capabilities
- `agents/agent-pages`: the agent page kind and its setup: identity, instructions and versions, context scope, model, tool modes, who may use it, drafts and activation, the feature module.
- `agents/agent-conversations`: talking to an agent and how it works: the tool loop, permissions and context limits, suggested changes and applying them, step and rate limits, protection against instructions inside workspace content, the Activity log and audit entries.
- `agents/agent-triggers`: starting an agent other than from its page: mentions in comments, schedules, the workflow step, the Ask AI panel and outside clients over MCP.
- `agents/agent-runtime`: Flowplan's side of the connection to personal-agents: run tokens, what the MCP server offers and checks for a run token, how Ask-first results are marked, Flowplan's own record of a run, and starting and following runs.

### Modified Capabilities
<!-- None: no existing spec in openspec/specs covers AI, workflows or page kinds. Skills (skills/mcp-skill-management) are used by agents but their requirements do not change. -->

## Impact

- **Code:** new `lib/agents/` (store, scope, run tokens, runtime client, run follower, triggers), `lib/mcp.ts` and `app/api/mcp/handler.ts` (shared tool catalogue, run-token guard, agent tools), `lib/workflows/nodes/ai.ts` (Ask agent node), comment mentions, `lib/instance-modules.ts`, every place that switches on `PageKind` (about 30 files in `lib/` and `components/`), new `components/agent/` for the three tabs.
- **Database:** new tables `agents`, `agent_versions`, `agent_conversations`, `agent_messages`, `agent_runs`, `agent_steps`, `agent_suggestions`, `agent_handle_history` and `agent_run_tokens`, also in `postgres-schema.json`. Raises `SCHEMA_VERSION`.
- **API:** commands `agent.*` on `/api/command`, a streaming route for chat, OpenAPI entries, both SDKs.
- **AI providers and cost:** model calls and provider keys for agents live in personal-agents; Flowplan's providers are unchanged. More tokens per answer than Ask AI (several model calls per answer), reported by the runtime and counted against the existing AI quota, plus new per-agent limits.
- **Deployment:** personal-agents must be deployed first. Flowplan joins the `coolify` Docker network and gets `AGENTS_URL` and `AGENTS_SERVICE_TOKEN`.
- **Docs:** help pages "Agents" (en, de), release notes, `lib/ai/help-docs.json`.
- **No breaking changes.** Existing AI features, skills and workflows keep working as before.
