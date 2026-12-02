# Design

## Context

See proposal.md for the motivation. The requirements are in `specs/agents/agent-providers`, plus the two modified requirements in `agent-pages` and `agent-runtime`. These facts about the code shape the approach:

- **AI settings** (`lib/ai/settings.ts`):
  - There is **one instance provider** `{kind, baseUrl, model, embeddingModel}` in `ai_instance.config`. Its key is sealed in `ai_instance.key_cipher` (`sealSecret(…, "ai-key:instance")`), or comes from `FLOWPLAN_AI_API_KEY` while the provider equals the environment's.
  - People may have **their own provider** (`ai_user_settings`), when the administration allows it.
  - **Model rules** (`lib/ai/model-policy.ts`) pick a model of the instance provider per person, group or role, and remember the provider kind.
  - **Prices** are listed per model.
  - `instanceProviderConfig()` (`lib/ai/resolve.ts`) is the single place that decrypts the instance key. It already answers `no-provider` and `key-unreadable`.
  - `listModels()` (`lib/ai/providers.ts`) returns model **names only**, with no capabilities.
- **Agents today:**
  - `aiGate(user, "agents")` checks the switches without a provider.
  - The model comes from personal-agents: `runModel()` and `runtimeModels()` call `GET /models`.
  - It is stored in `agents.model` as a runtime id (`google:gemini-flash-lite-latest`).
- **Exactly two places call `startRun`:**
  - `startAgentRun` in `lib/agents/runs.ts` handles chat, Ask AI and MCP `ask_agent`.
  - `startJobRun` in `lib/agents/jobs.ts` handles mentions, schedules and the workflow step through `agent_jobs`.
  - A job calls `startJobRun` again on every attempt until it is marked `started`. After that, it only follows the events: `runStatus` and `runEvents` with `Last-Event-ID`.
- **Runtime text that enters Flowplan:**
  - The error body of a refused `POST /runs` is logged with `console.error` in `runtime.ts`.
  - `done.error` is stored in `agent_runs.error` and `agent_jobs.error`, written to the audit entry and relayed live by `lib/agents/live.ts`.
  - The `tool-error` text is relayed live as a step preview.
  - `redactSecrets()` (`lib/ai/redact.ts`) already masks known secrets and key-shaped strings.
- **personal-agents today:**
  - It builds providers from `GOOGLE_GENERATIVE_AI_API_KEY`, `ANTHROPIC_API_KEY` and `OLLAMA_BASE_URL`, and names models `provider:model` (`google:…`, `anthropic:…`, `ollama:…`).
  - Its companion change `per-run-provider-config` (final contract, Decision 9) adds `provider` to `POST /runs`, checks the provider's host against `AGENTS_ALLOWED_PROVIDER_HOSTS`, never stores the key, and ends running runs with `error` "runtime restarted" when it is redeployed.

## Goals / Non-Goals

**Goals:**
- One place for provider, key and models. Agents follow every change in Administration → AI at their next run start.
- The key exists in Flowplan only sealed at rest and in memory for one request. It is never persisted next to agent data.
- No silent behaviour change: every refusal says what is missing and where to fix it.

**Non-Goals:**
- Running models in Flowplan, or adding tool calling to `lib/ai/providers.ts`.
- Several instance providers, or a provider per agent. One instance provider is what the AI settings model today.
- Using a person's own provider for agents (see Decision 3).
- Probing tool support automatically.
- Removing personal-agents' environment keys. That is an operations step after rollout, and the runtime code is the companion's concern.

## Decisions

### 1. "Models for agents": an administrator-curated list in the AI settings
`instanceSchema` gains `agentModels: {model: string, kind: AiProviderKind}[]` (at most 20, model names matching `MODEL_NAME`). The field is optional:

- `undefined` means never saved. It is then read as `[{model: provider.model, kind: provider.kind}]`, so an instance that already has a provider keeps working without any action.
- `[]` means the administrator removed every model, and agents then have no model.

An entry whose `kind` differs from the current provider's kind is *inactive*: shown struck out and never offered. This is the same rule as the model rules, so a Claude model never goes to OpenAI.

`components/ai-settings.tsx` gets a `SettingGroup` "Models for agents" below "Instance provider":
- the list
- an input with the existing "Fetch models" picker, which reuses `/api/ai/admin/models`
- a note that only models that can call tools belong here
- the reachability warning (Decision 6)

It is saved through the existing `saveInstanceAi`, which keeps `assertSettingsCaller`, `requireAdmin` and the audit entry. The audit detail gains the count of agent models, never names of keys.

**How tool capability is known. This is the decision the brief asked for.** The administrator's list is the source. The alternatives were weighed against the four provider kinds:

- *A static list per provider in Flowplan.* This works for Anthropic and Gemini by name family, but not for the kind that matters most here. "OpenAI-compatible" covers vLLM, LM Studio, LocalAI and OpenRouter, where model names are arbitrary. Ollama tags (`qwen3:8b`, custom Modelfiles) are arbitrary too. The list would also go stale with every model release.
- *Asking personal-agents.* The runtime would have to call the provider with the key to find out, or keep its own list, which is the second place of truth this change removes. It also adds an endpoint to the companion contract for a hint.
- *Asking the provider APIs.* `listModels()` returns names only. Capability fields exist on some providers, but not on all, and not uniformly. That is not verified for this codebase, and we don't build on it.
- *Administrator confirms (chosen).* The administrator already chooses the provider and the default model, and is the only one who knows what a self-hosted endpoint serves. It costs one list and is correct for every kind. A wrong entry fails loudly: the run ends with "model cannot call tools", which names the list to fix (Decision 7).

A later, purely additive improvement is a "suggested" badge in the picker from a name-family hint. It needs no spec change.

### 2. `agents.model` holds `kind:model`; legacy ids are mapped on read
The column stays. New saves store `kind:model` (`gemini:gemini-2.5-flash`, `ollama:qwen3:8b`), split at the **first** colon. A new `parseAgentModel(raw)` in `lib/agents/provider.ts` reads:

- `kind:model` with a Flowplan kind.
- The runtime's `google:` prefix, mapped to `gemini`. `anthropic`, `openai` and `ollama` stay as they are.
- A bare model name: one saved before the prefix, or typed through the API. It is taken as the current provider's kind.

The model is used only when it is an active entry of the list. Otherwise the run uses the default model for agents (spec "Default model for agents"). The mapping happens **at run time and in Setup**, not in a one-off data migration, because old ids come back through `agent_versions` restores, duplicates and imports. `agent.update` validates a new model against the active entries, and a value not in the list is refused with 400. Setup re-saves in the new form on the next save. No `SCHEMA_VERSION` change.

### 3. Instance provider only; the agent's model wins over model rules
Runs act as different people: the person chatting, the person who mentioned the agent, the owner of a schedule, or the person a workflow runs as. Using the acting person's own provider would make a shared agent's cost, model and data path depend on who triggered it, and would send their personal key to personal-agents. So agents use `instanceProviderConfig()` only, never `userProviderConfig()`.

The per-person model rules (`modelPolicyFor`) do not override the agent's model either. The agent's editor picks from a list the administrator curated, which is the administrator's cost control for agents. Quotas still apply per person through `requireQuota(user, {feature: "agents", model})`, as today.

*Alternative:* cap the agent's model by the acting person's rule. Rejected for now, because it makes one agent answer with different models for different people. It is an open question.

### 4. One resolver, called right before `POST /runs`
New `lib/agents/provider.ts`:

```
agentModelChoices(): {available, reason?, models: string[], defaultModel, provider: {kind, host, reach}}   // no key
resolveAgentProvider(agent): {ok: true, model, provider: {kind, model, apiKey?, baseUrl?}} | {ok: false, reason}
```

`resolveAgentProvider` reads `instanceAiSettings()`, applies Decision 1 and Decision 2, and calls `instanceProviderConfig()` for the decrypted key. `reason` is one of `no-provider`, `key-unreadable` or `no-agent-model`; the last one is new, in `AI_REASON_TEXT`, with German and English texts.

It translates Flowplan's kinds into the runtime's kinds with a pure function `toRuntimeProvider()`:

| Flowplan kind | `provider.kind` | `baseUrl` | `apiKey` |
|---|---|---|---|
| `gemini` | `google` | only if not the default host | required (Flowplan already requires it) |
| `anthropic` | `anthropic` | only if not the default host | required |
| `openai` | `openai-compatible` | always (stored, or `https://api.openai.com/v1`) | when set |
| `ollama` | `openai-compatible` | always: the stored native address + `/v1` (`http://ollama:11434/v1`) | when set |

The model is the bare model name. The request also keeps `agent.model` in the runtime's **legacy format** (`legacyRuntimeModel()`: `google:<m>`, `anthropic:<m>`, `ollama:<m>`; for `openai` the bare name), because the old runtime drops `provider` silently and runs `agent.model` on its environment key. The new runtime ignores `agent.model` when `provider` is present. So the field stays until a follow-up removes it after the runtime is confirmed deployed, and a runtime rollback behaves the same way.

The two run-start sites change the same way:

- **`startAgentRun`:**
  1. `aiGate`, as today.
  2. `resolveAgentProvider(agent)`. A refusal maps to 409 with the reason text, and nothing is recorded or sent.
  3. `requireQuota` with the resolved model, as today. Then record the run with `model`, mint the token, and `startRun({..., provider})`.
- **`startJobRun` and `executeAgentJob`:** the same resolve happens on every attempt **inside `startJobRun`**, never at enqueue time and never cached across attempts. A key rotated between two attempts is therefore picked up. A refusal goes through `failBeforeStart`: the run is recorded with the error and the job is not retried. This matches how a used-up quota is handled today. Once `started=1`, the job only follows, and `runStatus` and `runEvents` have no body. So "resume and stop never resend" holds by construction. The one exception is a run lost in a runtime restart: it is replaced by a fresh run with a new ID (Decision 10), and the fresh run is a new start.

The provider object is passed straight into `startRun` and is never assigned to anything that outlives the call: no job column, no `agent_runs` field, no closure kept by the follower.

`runModel()` and `runtimeModels()` are removed. `agent_runs.model` stores the bare model name, which also keys the price list and the quota.

### 5. Redaction at the boundary where runtime text enters Flowplan
The follower may run on another instance than the one that started the run, and it holds no key. So redaction does not depend on having the key in memory from the start. `lib/agents/runtime.ts` gets `scrub(text)`, which calls `redactSecrets(text, [instanceKey().key, envKey])`. It reads the current keys only when there is error text to clean, and always applies the pattern masks. It is applied in one place, in `runtime.ts`, to:

- the error text of a refused `POST /runs` before `console.error`
- every `HttpError` message built from runtime answers
- `done.error` and `tool-error.error` in `parseBlock`, before an event reaches `followRun`, `live.ts`, `finishRun` or `agent_jobs`

`jobFailed` messages also pass `scrub`, because they can wrap fetch errors. `RunRequest` is never logged, and `startRun` drops the request body from any thrown error.

### 6. Reachability warnings
`agentModelChoices().provider.reach` is one of `ok`, `loopback` or `private`, computed from the provider host:

- `loopback`: `localhost`, `*.localhost`, `127.0.0.0/8` or `::1`. This gets a warning, because personal-agents' container is not Flowplan's host.
- `private`: private IP ranges, single-label names such as `ollama`, or `.local`, `.lan` and `.internal`, reusing the logic of `isLocalProvider()`. This gets a note that the address must resolve on the network personal-agents is in. On Coolify that is the `coolify` network, as in `AGENTS_URL=http://personal-agents:8080`.

Both warnings show in Administration → AI (next to the provider address and in "Models for agents") and in Setup. Only the host is shown, never the full URL. Saving is not blocked: in development both apps may share the host, and then `localhost` is right.

### 7. Errors from personal-agents
`startRun` currently maps every 422 to "model not offered". It is remapped to the final contract. The German and English texts go in `lib/i18n-errors.ts`, and every runtime text passes `scrub` first (Decision 5).

| Runtime answer | Flowplan message | Job |
|---|---|---|
| `400` whose body names `provider.baseUrl` and a host | "personal-agents does not allow {host}. Add it to AGENTS_ALLOWED_PROVIDER_HOSTS of personal-agents, or use another provider address." (HTTP 422) | fail, no retry |
| other `400` (schema) | "The agent could not be started." The redacted body goes to the log. | fail, no retry |
| `429` | "Too many agents are running right now…", as today | retry |
| `401` | the service token, as today ("agents are unavailable") | retry |
| `done.error` starting with `model does not support tool calls` | "The model {model} cannot call tools. An administrator can remove it from Administration → AI → Models for agents." | stored on the run |
| `done.error` = `the model provider refused the API key` | "The AI provider refused the API key. An administrator can check it in Administration → AI." | stored on the run |
| `done.error` = `runtime restarted`, or 404 for a run Flowplan saw running | Decision 10 | Decision 10 |

The host is parsed from the refusal body and shown, never the URL path. The run-time strings are matched by prefix in one function, `runtimeErrorText()`, used by `finishRun` and `live.ts`, so stored and live texts agree.

### 8. Setup and the models endpoint
`GET /api/agents/{pageId}/models` (`views.agentModels`) answers from `agentModelChoices()`:

```
{available, reason?, isAdmin, models, defaultModel, missing, reach}
```

It contains no key, no URL and no request to personal-agents.

`agent-setup.tsx`:
- The intro becomes "From the models for agents in Administration → AI."
- "personal-agents cannot be reached" is replaced by the reason texts: no provider, key unreadable, no model for agents. Administrators get a link to `#/admin/ai`, and others get "Ask an administrator".
- The `missing` warning stays.
- The `reach` warning is added.

Option values are `kind:model`, and labels are the bare model. All strings go through `t(de, en)` and `npm run i18n`, with fr, ru and zh filled.

### 9. Contract with `per-run-provider-config` (dependency, final)
These points come from the companion's final plan, and `tests/helpers/fake-agents-runtime.ts` encodes them:

1. **The `POST /runs` body** gains `provider: {kind: "google"|"anthropic"|"openai-compatible", model, apiKey?, baseUrl?}`.
   - `apiKey` is required for `google` and `anthropic`.
   - `baseUrl` is required for `openai-compatible`.
   - There is no `ollama` kind: Ollama is `openai-compatible` with `…/v1` (Decision 4).
2. **With `provider` present,** `agent.model` is ignored, and the runtime never falls back to its environment keys. Without `provider` (only the old runtime, or an older Flowplan), the environment keys and `AGENTS_ALLOWED_MODELS` apply. That settles "env keys remain a fallback": it is the runtime's path for requests without `provider`, never a Flowplan path.
3. **The old runtime** silently drops `provider` and runs `agent.model` on its environment key. Flowplan therefore keeps sending `agent.model` in the legacy format (Decision 4) until the new runtime is confirmed deployed.
4. **Refusals:**
   - `400` for schema errors, or for a `baseUrl` host that is not in `AGENTS_ALLOWED_PROVIDER_HOSTS`. The default allows `generativelanguage.googleapis.com,api.anthropic.com`, and `http://host` entries are allowed for an internal Ollama. The body names the field and the host, never the key.
   - `429` at the concurrency limit.
   - Run-time errors: `model does not support tool calls: <label>` and `the model provider refused the API key`.
5. **The key is not stored** by the runtime. Events, status and stop work without it.
6. **After a runtime redeploy,** running runs end as `error` "runtime restarted". With the memory store, a lost run answers 404. The same `runId` then returns 200 with the errored record, so a retry needs a **new** `runId` (Decision 10).
7. **`GET /models`** is kept, but lists only the environment-fallback models, possibly none. Flowplan no longer calls it.

The fake runtime gains:
- `FakeRunBody.provider`
- a record of every request (method, path, headers, body)
- the 400 host refusal
- scripted `done.error` and `tool-error` texts
- a `restart()` that ends running runs with "runtime restarted", or forgets them, to simulate the memory store

### 10. Runs lost in a runtime restart start fresh with a new run ID
The runtime cannot resume a run after a restart, because it does not have the key. Today a job's `run_id` is fixed when the job is queued, and retries reuse it for idempotency. That is still right for the case "`POST /runs` answer lost". It is wrong once the runtime has ended the run with "runtime restarted".

- **Detection:** the follower sees `done` with `error` "runtime restarted", or `runStatus`/`runEvents` answers 404 for a run Flowplan recorded as running. `finishRun` records the old run as `error` with the text "Interrupted by a restart of personal-agents", so Activity shows it.
- **Background jobs** (`executeAgentJob`): if the lost run served no change (no `agent_steps` row with a change tool and outcome `ok` or `applied`) and attempts remain, the job gets a **new `run_id`** together with `started=0`, `last_event=0` and `answer=''`, in one fenced update. The next attempt goes through `startJobRun`, so it records a new run, resolves the provider again and sends it. Waiting Ask-first suggestions of the lost run stay attached to it. If the run already made a change, the job fails with "Interrupted by a restart of personal-agents after it made changes", so no change is made twice. Mentions post their reply for the job's current `run_id`, and the workflow step reads the current `run_id` when it wakes.
- **Chat, Ask AI and MCP** (person waiting): there is no automatic retry. The live stream sends the error "The answer was interrupted by a restart of personal-agents. Send your message again." `ask_agent` returns the run with status `error` and that text.

*Alternative:* retry chat automatically too. Rejected, because the person sees a half-answer and may already have applied suggestions. Sending again is one click.

## Risks / Trade-offs

- **[Key in transit to personal-agents]** → It travels only on Coolify's internal network (`http://personal-agents:8080`), with the service token, in one request per run start. It is never sent on resume or stop. This is an accepted trade-off of moving keys to Flowplan, and it is better than two stored copies. Moving the hop to TLS or Keycloak client credentials is add-agents' later step.
- **[The administrator lists a model that can't call tools]** → The run fails loudly with a message naming the list (Decision 7). Nothing is half-done.
- **[Upgrade leaves agents without a model]** → Mitigated by `agentModels` defaulting to the instance default model. When the instance has no provider at all, runs are refused with a clear reason. Prod must have an instance provider before the deploy (Migration Plan).
- **[Runtime text leaks the key]** → Redaction at the single entry point (Decision 5), plus canary tests over every table, the log, the SSE stream and the Activity view.
- **[Old agents silently change model]** → The mapping keeps the model when it is offered. Otherwise Setup shows the existing "no longer offered" warning, and Activity records the model each run used.
- **[Contract drift]** → Decision 9 is the checklist, and the fake runtime encodes it. The companion's contract test is the other half.
- **[`localhost` providers work for Flowplan but not for agents]** → The warning in both places, without blocking (Decision 6).
- **[A runtime redeploy repeats work]** → A background run lost in a restart is started again only when it made no change. Otherwise it fails with the reason (Decision 10). Chat asks the person to send again.
- **[Runtime still the old version after the Flowplan deploy]** → The legacy `agent.model` keeps runs working on the runtime's environment key. Step 4 of the Migration Plan confirms the new runtime before the keys are removed.

## Migration Plan

1. **Before deploy (prod, Coolify app `flowplan`, branch `prod`):**
   - Check that Administration → AI has an instance provider with a key, and that its address is reachable from `personal-agents` on the `coolify` network, not `localhost`.
   - If the provider is OpenAI-compatible or Ollama, add its host to personal-agents' `AGENTS_ALLOWED_PROVIDER_HOSTS`, for example `http://ollama:11434`. Google and Anthropic are allowed by default.
   - If the provider is Gemini, make the default model the one agents use today (`gemini-flash-lite-latest`), or add it to the list after the deploy.
2. **Deploy personal-agents** with `per-run-provider-config`, keeping its environment keys. Requests without `provider` still work. Its redeploy ends running runs with "runtime restarted". The old Flowplan marks them failed, and new runs start normally.
3. **Deploy Flowplan.** Agents now send `provider`, plus `agent.model` in the legacy format. If the runtime were still the old one, runs would keep working on its environment keys. Existing agents with `google:gemini-flash-lite-latest` keep that model when it is in "Models for agents". Otherwise they use the default, with Setup's warning.
4. **Confirm the new runtime is live:** a run's `start` event names the provider's model, and Activity shows success with a model only Flowplan knows. Then the administrator reviews Administration → AI → Models for agents.
5. **Remove** `GOOGLE_GENERATIVE_AI_API_KEY`, `ANTHROPIC_API_KEY` and `OLLAMA_BASE_URL` from personal-agents. From then on, a runtime rollback would fail runs that lack those keys, so restore the keys before rolling the runtime back. A follow-up change drops the legacy `agent.model` field.
6. **Rollback of Flowplan:** redeploy the previous Flowplan. It ignores `agentModels` in the config JSON. If step 5 is done, restore the runtime's environment keys first. `kind:model` values in `agents.model` match no runtime id, so the old Flowplan falls back to the runtime's default model, with Setup's warning. Nothing breaks.

## Open Questions

- Should an administrator's per-person model rule cap an agent's model, for example a person limited to a small model talking to an agent set up with a large one? The current answer is no: the agent's model wins and the quota still counts. A cap can be added later without changing the contract.
- Should the "Fetch models" picker show a "suggested for agents" badge from a name-family hint? It is additive, and the administrator's list stays the source.
- Once the environment keys are removed from personal-agents everywhere, the runtime's `GET /models` and its fallback path can be deleted. That belongs to a follow-up in personal-agents.
