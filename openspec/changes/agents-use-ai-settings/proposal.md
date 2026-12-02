# Proposal

## Why

Agents have two places where models are set up. Flowplan's AI settings (Administration → AI) hold the instance provider, its key (sealed with `FLOWPLAN_ENCRYPTION_KEY`), the per-person model rules, prices and quotas. personal-agents holds its own provider keys in its environment, and Setup's model choice lists the runtime's `GET /models` (add-agents design §3, §14). So an administrator who changes the provider or key in Flowplan changes every AI feature except agents. Agents also run on models and keys that Flowplan's quota, price list and audit know nothing about. The maintainer decided: **Flowplan's AI settings are the single place where models are configured; personal-agents only runs them.**

## What Changes

- **Models for agents in Administration → AI.** A new section "Models for agents" lists the models of the instance provider that agents may use. Only the administrator can say which of them can call tools. It starts with the instance's default model, and the administrator adds or removes models (from "Fetch models" or typed). Each entry is stored with the provider kind it was chosen for, so a model never goes to a provider of another kind (the same rule as the model rules).
- **Setup's model list comes from Flowplan.** The model choice on an agent's Setup tab lists the models for agents, with "Default" meaning the instance default (or the first model for agents). It no longer asks personal-agents. When no model is usable by agents, Setup explains why and links to Administration → AI.
- **Every run start sends the provider.** Chat, Ask AI, MCP `ask_agent`, mentions, schedules and the workflow step decrypt the instance provider just before `POST /runs` and send `provider: {kind, model, apiKey?, baseUrl?}` in the runtime's kinds (`google`, `anthropic`, `openai-compatible`). This field is the contract of the companion personal-agents change `per-run-provider-config`. Resuming a run's events (`Last-Event-ID`), reading its status and stopping it send no provider. A job attempt that calls `POST /runs` again resolves and sends the provider again. A background run lost in a runtime restart is started again with a new run ID, unless it already made a change. Chat asks the person to send again.
- **The key never stays anywhere.** It is held in memory only for the `POST /runs` request. Error texts from personal-agents (start refusals, `done.error`, `tool-error`) are redacted before they reach `agent_runs`, `agent_jobs`, Activity, the audit log, logs or the browser stream. Canary tests check this.
- **Clear refusals.** When the AI settings have no provider usable by agents (none set, key missing or unreadable, no model for agents), a run start is refused with a message that names the reason and where to fix it, and nothing is sent to personal-agents. Background jobs record the refusal on the run like a used-up quota. The AI switches (`aiGate("agents")`), the "selected people" policy, guests and the quotas apply as today.
- **Reachability.** personal-agents calls the provider from its own container, so `localhost` means something else there. Administration → AI and Setup warn when the provider address is a loopback address, and give a softer warning for private or single-label addresses. When personal-agents refuses the provider's host (its egress allowlist), the person sees a message that names the host and says it must be allowed in personal-agents.
- **Migration.** Agents keep their stored model. Old runtime ids (`google:gemini-flash-lite-latest`, `anthropic:…`, `ollama:qwen3:8b`) are mapped when they are read: the prefix becomes the provider kind (`google` becomes `gemini`). A model that is among the models for agents is kept. Any other model falls back to the default, and Setup warns, as it does today for a removed model. personal-agents' own environment keys remain its fallback only for run requests without `provider`, that is, from an older Flowplan during the rollout. This Flowplan always sends `provider` or refuses the run. Once both apps are deployed, the keys can be removed from personal-agents.

## Capabilities

### New Capabilities
- `agents/agent-providers`: which models agents may use, and how Flowplan hands the provider to personal-agents for a run. Covers the "Models for agents" list in the AI settings, how tool calling is known, the provider sent with each run start, keeping the key out of storage, logs and errors, refusals when no provider is usable, the reachability warnings and the host refusal.

### Modified Capabilities
- `agents/agent-pages`: requirement "Model and limits". The model comes from the models for agents in Flowplan's AI settings instead of personal-agents' `GET /models`, and the fallback is the default model for agents.
- `agents/agent-runtime`: requirement "Starting and following runs". Starting a run resolves the AI settings provider and sends it with the run, and refuses the run when there is none. Following, resuming and stopping send no provider.

These two capabilities come from `add-agents`, which is merged on `main` but not yet archived. `add-agents` has to be archived, or its specs synced, before this change is archived.

## Impact

- **Code:**
  - `lib/agents/runtime.ts`: `provider` in `RunRequest`. `runModel` and `runtimeModels` are removed from run starts. Error mapping for "host not allowed" and "model cannot call tools". Redaction.
  - New `lib/agents/provider.ts`: resolves the instance provider for agents, maps legacy ids and runs the reachability check.
  - `lib/agents/runs.ts`, `lib/agents/jobs.ts`: resolve the provider just before `startRun`.
  - `lib/agents/follower.ts`: redacts `done.error` and relayed errors.
  - `lib/agents/views.ts` (`agentModels`), `components/agent/agent-setup.tsx`.
  - AI settings: `lib/ai/settings.ts` (`agentModels`), `lib/ai/resolve.ts` (helper reuse), `components/ai-settings.tsx`.
  - `tests/helpers/fake-agents-runtime.ts`.
- **API:** `GET /api/agents/{pageId}/models` answers from the AI settings, in a new shape. Admin AI settings gain `agentModels`. The browser never receives a key or a full provider URL.
- **Database:** no new tables or columns. `agents.model` keeps its column and now holds `kind:model`. `agentModels` is stored in the existing `ai_instance.config` JSON. No `SCHEMA_VERSION` change.
- **Dependency:** personal-agents `per-run-provider-config`, whose final contract is in design Decision 9:
  - `provider` kinds are `google`, `anthropic` and `openai-compatible`. Ollama is `openai-compatible` at `…/v1`.
  - Hosts are refused with 400 when they are not in `AGENTS_ALLOWED_PROVIDER_HOSTS`.
  - Runs end with "runtime restarted" when the runtime is redeployed.
  - Flowplan keeps sending `agent.model` in the legacy format, because the old runtime drops `provider`.
  - personal-agents is deployed first.
- **Deployment:** Coolify, app `flowplan`, branch `prod`, `AGENTS_URL=http://personal-agents:8080`. Order: personal-agents first, then Flowplan. Then the administrator checks Administration → AI → Models for agents and removes the env keys from personal-agents.
- **Docs:** the help page "Agents" (en, de), release notes and `lib/ai/help-docs.json`.
- **No breaking change for people:** existing agents keep answering, with the mapped model or the default.
