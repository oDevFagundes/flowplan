# Tasks

Flowplan's AI settings become the only place where models for agents are set up (design.md). This change depends on personal-agents `per-run-provider-config` (design Decision 9), which is deployed first.

**Test rule for this Mac:** run only the targeted test files, never `npm test` or the whole browser suite, because CI runs the full suite. The command for a task's files:
`node --import tsx --import ./tests/helpers/cleanup.mjs --test --test-concurrency=2 <files>`.
Then run `npm run typecheck`, and for UI tasks the one browser spec named in the task. New UI strings are written as `t("Deutsch", "English")`. After that, run `npm run i18n`, fill fr, ru and zh in `locales/` (`npm run i18n -- --check` shows none missing), and put new German `HttpError` texts with their English in `lib/i18n-errors.ts`.

## 1. Fake runtime with the final contract

- [ ] 1.1 Extend `tests/helpers/fake-agents-runtime.ts` to the final contract (design Decision 9):
  - `FakeRunBody.provider` (`google`, `anthropic` or `openai-compatible`; `apiKey` required for the first two, `baseUrl` for the last), and `agent.model` still accepted.
  - A request log (method, path, headers, body).
  - A configurable host allowlist that answers `400` naming `provider.baseUrl` and the host.
  - Scripted `done.error` and `tool-error` texts.
  - `restart({forget})`: ends running runs with `error` "runtime restarted", or forgets them so they answer 404. The same `runId` then answers 200 with the errored record.

  Verify: `tests/agents-runtime.test.ts` passes unchanged (run it alone at `--test-concurrency=2`), and a new case in it shows the 400 host refusal and `restart()`.

## 2. "Models for agents" in the AI settings

- [ ] 2.1 Add `agentModels?: {model, kind}[]` (at most 20, names matching `MODEL_NAME`) to `instanceSchema` in `lib/ai/settings.ts`. Add `agentModelList(settings)` to read it:
  - never saved: the instance default model
  - entries of another kind: inactive

  Saving goes through `saveInstanceAi`, and the audit detail gets the count only. Verify: a new `tests/agents-provider.test.ts` covers the spec "Models for agents" scenarios (added, kind changes, never saved, API token or demo refused with 403).
- [ ] 2.2 Add the `SettingGroup` "Models for agents" to `components/ai-settings.tsx` below "Instance provider":
  - the list, with inactive entries struck out and a remove button
  - the input with the existing "Fetch models" picker
  - the note that only models that can call tools belong here
  - the reachability warning (task 3.3)

  Strings via `t()`, then `npm run i18n` with fr, ru and zh filled. Verify: `npm run typecheck`, and `tests/browser/agents.spec.ts` gains a step in which an administrator adds a model and Setup offers it (run only that spec).
- [ ] 2.3 Document "Models for agents" and the reachability note in the help page "Agents" (en, de) and `lib/ai/help-docs.json`. Verify: `tests/ai-help.test.ts` passes, run alone.

## 3. Resolver and model mapping

- [ ] 3.1 Write `lib/agents/provider.ts` (design Decisions 2 and 4):
  - `parseAgentModel()` splits at the first colon and maps `google` to `gemini`.
  - `agentModelChoices()` returns no key and no URL.
  - `resolveAgentProvider(agent)` uses `instanceProviderConfig()` only, ignores the person's own provider and the model rules, and returns the reasons `no-provider`, `key-unreadable` or the new `no-agent-model`, which goes in `AI_REASON_TEXT`.
  - `toRuntimeProvider()` maps the kinds (`gemini` to `google`, `openai` to `openai-compatible` with a base URL, `ollama` to `openai-compatible` with `<baseUrl>/v1`).
  - `legacyRuntimeModel()` builds the old runtime id.

  Verify: `tests/agents-provider.test.ts` covers mapping (`google:gemini-flash-lite-latest`, `ollama:qwen3:8b`, a bare name), the default model rule, the kind table, a person with an own provider getting the instance provider, and each refusal reason.
- [ ] 3.2 Make `agent.update` in `lib/agents/store.ts` accept only active entries, stored as `kind:model`. Restore and duplicate keep old values, which are mapped at read time. Verify: `tests/agents.test.ts` gets cases for an unlisted model refused with 400 and a restored legacy model mapped. Run both files.
- [ ] 3.3 Compute the reachability flag (`ok`, `loopback` or `private`, design Decision 6), reusing the host logic of `isLocalProvider()`. Verify: unit cases in `tests/agents-provider.test.ts` for `localhost`, `127.0.0.1`, `[::1]`, `ollama`, `10.0.0.5`, `api.anthropic.com`.

## 4. Sending the provider at every run start

- [ ] 4.1 In `lib/agents/runtime.ts`:
  - Add `provider` to `RunRequest`, and keep `agent.model` set to `legacyRuntimeModel()`.
  - Remove `runModel` and `runtimeModels`.
  - Map refusals as in design Decision 7: a 400 host refusal becomes the host message with no retry, other 400s go to the log redacted, and 429 and 401 behave as today.
  - Add `scrub()` (`redactSecrets` with the current instance and environment keys), applied to error bodies, every message built from runtime answers, and `done.error` and `tool-error` in `parseBlock`.
  - Add `runtimeErrorText()` for "model does not support tool calls", "the model provider refused the API key" and "runtime restarted".

  Verify: `tests/agents-runtime.test.ts` covers each mapping and asserts that `runEvents`, `runStatus` and `stopRun` requests carry no `provider` and no key.
- [ ] 4.2 In `startAgentRun` (`lib/agents/runs.ts`, which serves chat, Ask AI and MCP): call `aiGate`, then `resolveAgentProvider` (a refusal is a 409 with the reason, and nothing is recorded or sent), then `requireQuota` with the resolved model, then `startRun({..., provider})`. Verify: `tests/agents-runs.test.ts` and `tests/agents-ask.test.ts` check that the fake runtime's log shows `provider` with the decrypted key for chat and Ask AI, that a refusal sends nothing and records no run, and that the quota is still checked first.
- [ ] 4.3 In `startJobRun` and `executeAgentJob` (`lib/agents/jobs.ts`, which serve mentions, schedules and the workflow step): resolve on every attempt inside `startJobRun`, never at enqueue time. A refusal goes through `failBeforeStart` without retry, and so does a host refusal. Verify: `tests/agents-jobs.test.ts`, `tests/agents-mentions.test.ts` and `tests/agents-workflow.test.ts` show that:
  - each trigger sends `provider`
  - a key rotated between two attempts is sent new on the retry
  - a resumed job (lost lease) makes no `POST /runs`
  - `key-unreadable` fails the job with no retry
- [ ] 4.4 Handle runs lost in a runtime restart (design Decision 10):
  - `finishRun` records "Interrupted by a restart of personal-agents" for `done.error` "runtime restarted", or for a 404 on a run Flowplan saw running.
  - A job whose lost run served no change gets a new `run_id` with `started=0`, `last_event=0` and `answer=''` in one fenced update, and is queued again within `MAX_ATTEMPTS`.
  - A job whose lost run made a change fails with its reason.
  - Chat and Ask AI get the live error "send again", and `ask_agent` answers status `error`.

  Verify: `tests/agents-jobs.test.ts` uses `restart()` to cover a read-only schedule run that starts again with a new ID and the provider (Activity shows both runs), a workflow run with an Allowed change that fails without a new run, and the forgotten-run (404) case. `tests/agents-live.test.ts` covers the chat message.
- [ ] 4.5 MCP `ask_agent`: confirm it goes through `startAgentRun` with no extra path. Verify: `tests/agents-mcp.test.ts` sees `provider` in the fake runtime's log for `ask_agent`.

## 5. The key never stays anywhere

- [ ] 5.1 Write a canary test in `tests/agents-provider-secrets.test.ts`:
  - Store the instance key `sk-canary-…` through `saveInstanceAi`.
  - Run chat, a schedule job and a mention job against the fake runtime, which:
    - echoes the request body in a 400
    - emits `done.error` and `tool-error` containing the canary and `?key=<canary>`
  - Assert that the canary **is** in the `POST /runs` bodies, so the test is not vacuous.
  - Assert that the canary is absent from every column of `agent_runs`, `agent_messages`, `agent_steps`, `agent_suggestions`, `agent_jobs` (task, source, answer, error), `agent_conversations`, the audit log and notifications.
  - Assert that it is also absent from captured `console.error` and `console.warn`, from the SSE events relayed by `lib/agents/live.ts`, from the Activity view JSON (`lib/agents/views.ts`), and from `GET /api/agents/{pageId}/models`.

  Verify: the file passes alone at `--test-concurrency=2`.

## 6. Setup's model section

- [ ] 6.1 Make `views.agentModels` answer from `agentModelChoices()`: `{available, reason?, isAdmin, models, defaultModel, missing, reach}`, with no request to personal-agents. Verify: `tests/agents-views.test.ts` checks the shape, that there is no key or URL, `missing` for a removed model and for an unmappable legacy id, `reason` for no provider and for an unreadable key, and that the fake runtime's log has no `GET /models`.
- [ ] 6.2 Update `components/agent/agent-setup.tsx`:
  - The intro becomes "From the models for agents in Administration → AI."
  - Option values are `kind:model`, with the bare model as the label.
  - Reason texts replace "personal-agents cannot be reached": a link to `#/admin/ai` for administrators, "Ask an administrator" for others.
  - Keep the `missing` warning, and add the `reach` warning.
  - Strings via `t()`, then `npm run i18n` with fr, ru and zh filled.

  Verify: `npm run typecheck`, and run only `tests/browser/agents.spec.ts`, extended so that Setup lists the AI settings models, shows the no-provider note to a non-administrator, and shows the `localhost` warning.

## 7. Integration and release

- [ ] 7.1 Recheck the contract against personal-agents' final `per-run-provider-config` specs (design Decision 9), field by field, and record any difference in this change before merging. Verify: a written checklist in the pull request description.
- [ ] 7.2 Add release notes (`release-notes/`, en and de) and a short entry in the deploy docs:
  - the deploy order
  - `AGENTS_ALLOWED_PROVIDER_HOSTS` for OpenAI-compatible and Ollama hosts
  - checking "Models for agents"
  - removing the environment keys from personal-agents after confirming the new runtime (design Migration Plan)

  Verify: the notes render in Administration → What's new on a local server.
- [ ] 7.3 Final local check: `npm run typecheck`, then all test files touched by this change in one run at `--test-concurrency=2`:
  - `tests/agents-provider.test.ts`, `tests/agents-provider-secrets.test.ts`
  - `tests/agents-runtime.test.ts`, `tests/agents-runs.test.ts`, `tests/agents-jobs.test.ts`
  - `tests/agents-mentions.test.ts`, `tests/agents-workflow.test.ts`, `tests/agents-mcp.test.ts`, `tests/agents-ask.test.ts`
  - `tests/agents-live.test.ts`, `tests/agents-views.test.ts`, `tests/agents.test.ts`

  Then `tests/browser/agents.spec.ts` alone. CI runs the full suite. Verify: all pass, and CI is green on the pull request.

## Workflow follow-up

- Archive `add-agents` (or sync its specs) before archiving this change. The deltas for `agents/agent-pages` and `agents/agent-runtime` modify requirements that only exist in `add-agents` (`openspec validate` reports this).
- Deploy on Coolify: personal-agents first, then Flowplan (app `flowplan`, branch `prod`, `AGENTS_URL=http://personal-agents:8080`). Confirm the new runtime, then remove the runtime's environment keys.
- A follow-up change removes the legacy `agent.model` field once the new runtime is confirmed everywhere.
