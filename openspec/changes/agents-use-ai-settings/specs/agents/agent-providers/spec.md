# Spec Delta

## Purpose

Makes Flowplan's AI settings the single place where models for agents are set up: which models of the instance provider agents may use, and how Flowplan gives personal-agents that provider, with its key, for each run without keeping the key anywhere else.

## ADDED Requirements

### Requirement: Models for agents in the AI settings
Administration → AI SHALL have a list "Models for agents": models of the instance provider that the administrator confirms can call tools. Only these models SHALL be offered to agents. Each entry SHALL remember the provider kind it was chosen for. After the instance switches to another kind, entries of the old kind SHALL be inactive and shown as such. While the list was never saved, it SHALL hold the instance's default model.

#### Scenario: Administrator adds a model
- **WHEN** an administrator with an Anthropic instance provider adds `claude-haiku-4-5` to "Models for agents" and saves
- **THEN** every agent's Setup offers `claude-haiku-4-5`, and the audit log records the change without any key

#### Scenario: Provider kind changes
- **WHEN** the instance provider changes from Anthropic to Gemini while "Models for agents" holds `claude-haiku-4-5`
- **THEN** that entry is shown as inactive, is not offered in Setup, and no run uses it

#### Scenario: List never saved
- **WHEN** an instance provider with default model `gemini-2.5-flash` is set up and "Models for agents" was never saved
- **THEN** agents are offered `gemini-2.5-flash` only

#### Scenario: Only from a browser session
- **WHEN** a request with an API token or in the demo tries to change "Models for agents"
- **THEN** it is refused with 403, as for every other AI setting

### Requirement: Tool calling is confirmed by the administrator
Flowplan SHALL NOT decide from the model name or from personal-agents whether a model can call tools. The administrator's list SHALL be the only source. The section SHALL say that only models that can call tools belong in it. When a run fails because the model cannot call tools, the person SHALL see a message that names the model and says an administrator should remove it from "Models for agents".

#### Scenario: Model without tool calling
- **WHEN** a person talks to an agent whose model is listed, and personal-agents ends the run with "model does not support tool calls"
- **THEN** the run ends with an error naming the model and pointing to Administration → AI → Models for agents

#### Scenario: Provider refuses the key
- **WHEN** personal-agents ends a run with "the model provider refused the API key"
- **THEN** the person sees that the AI provider refused the API key and that an administrator can check it in Administration → AI

### Requirement: Default model for agents
The default model for agents SHALL be the instance's default model when it is in "Models for agents", and otherwise the first active entry of the list. An agent without a chosen model, or whose chosen model is not an active entry, SHALL run with the default model for agents.

#### Scenario: Instance default not in the list
- **WHEN** the instance's default model is `llama3.1` and "Models for agents" holds only `qwen3:8b`
- **THEN** agents without a chosen model run with `qwen3:8b`

### Requirement: Provider sent with every run start
Every run start SHALL send personal-agents the instance provider as `provider: {kind, model, apiKey?, baseUrl?}`, in the runtime's kinds (`google`, `anthropic`, `openai-compatible`), whatever the trigger: chat, Ask AI, MCP, mention, schedule or workflow step. It SHALL be resolved from the current AI settings at the moment of the request. Requests that read events (also resuming with `Last-Event-ID`), read status or stop a run SHALL NOT carry it.

#### Scenario: Chat run
- **WHEN** a person sends a message to an agent and the instance provider is Anthropic with a stored key
- **THEN** the `POST /runs` request carries `provider` with kind `anthropic`, the agent's model and the decrypted key

#### Scenario: Ollama provider
- **WHEN** the instance provider is Ollama at `http://ollama:11434` with model `qwen3:8b`
- **THEN** the run is sent with kind `openai-compatible`, base URL `http://ollama:11434/v1`, model `qwen3:8b` and no key

#### Scenario: Older runtime during the rollout
- **WHEN** personal-agents still runs a version that ignores `provider`
- **THEN** the request also names the model in the runtime's own format (`google:gemini-2.5-flash`), so the run still works on the runtime's environment key

#### Scenario: Resuming events
- **WHEN** a background worker resumes a started run's events after a lost lease
- **THEN** its requests to personal-agents carry no provider and no key

#### Scenario: Retry of a job that did not start
- **WHEN** a job's first `POST /runs` failed with "agents are unavailable" and the administrator replaced the key before the retry
- **THEN** the retry sends the provider with the new key

#### Scenario: Stop
- **WHEN** a person stops a running answer
- **THEN** the stop request carries no provider and no key

### Requirement: Only the instance provider
Agents SHALL use only the instance provider. A person's own provider SHALL NOT be used for agent runs, also not when that person talks to the agent or is the one it runs as. The per-person model rules SHALL NOT change an agent's model. The quotas SHALL apply as for the instance provider.

#### Scenario: Person with an own provider
- **WHEN** a person who chose their own provider in Settings → AI talks to an agent
- **THEN** the run uses the instance provider and the agent's model, and the tokens count against the person's quota

### Requirement: The key stays out of storage, logs and errors
The provider key SHALL only be held in memory to build the `POST /runs` request. It SHALL NOT be stored in agent runs, messages, steps, suggestions, jobs (task, source, answer, error), the Activity tab, the audit log, notifications, server logs, the browser stream or any error message. Error texts from personal-agents SHALL be redacted of the key and of anything shaped like a key before they are stored, logged or shown.

#### Scenario: Runtime echoes the key in an error
- **WHEN** personal-agents answers a run start with an error text that contains the key
- **THEN** the person sees an error without the key, and the key is in no table, log line or event

#### Scenario: Provider error during a run
- **WHEN** a run ends with `done.error` or a `tool-error` whose text contains the key or an `?key=` parameter
- **THEN** the stored run error, the job error, the audit entry and the browser stream show the text with the key masked

### Requirement: Refusal when no provider is usable by agents
When the AI switches allow agents but the AI settings have no provider usable by agents (no instance provider, a required key missing, a stored key that cannot be decrypted, or no active model for agents), a run start SHALL be refused before anything is sent to personal-agents, with a message naming the reason and Administration → AI. A background job SHALL record the refusal as the run's error without retrying.

#### Scenario: No model for agents
- **WHEN** a person sends a message to an agent while "Models for agents" has no active entry
- **THEN** the message is refused with "No model for agents is set up. An administrator can add one in Administration → AI.", and no run is recorded as started

#### Scenario: Key cannot be decrypted
- **WHEN** a schedule's run is due while the stored instance key cannot be decrypted
- **THEN** the run is recorded with the error that the stored API key cannot be decrypted, and the job is not retried

#### Scenario: AI switched off for the person
- **WHEN** a person who switched agents off in Settings → AI talks to an agent
- **THEN** the message is refused with that reason, as before this change

### Requirement: Setup explains a missing provider
When no provider is usable by agents, the Setup tab's model section SHALL say why. A person who is an administrator SHALL get a link to Administration → AI. Others SHALL be told to ask an administrator. Setup SHALL still open and save the rest of the setup.

#### Scenario: Editor without admin rights
- **WHEN** an editor who is not an administrator opens Setup while no instance provider is set up
- **THEN** the model section says no AI provider is set up for agents and to ask an administrator, and the other sections can be saved

### Requirement: Warning for provider addresses personal-agents cannot reach
Administration → AI and Setup SHALL warn when the instance provider's address is a loopback address (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`), because personal-agents calls it from its own container. They SHALL give a softer note for private or single-label addresses, which must be reachable on the network personal-agents is in. Neither SHALL block saving.

#### Scenario: Ollama on localhost
- **WHEN** an administrator saves an Ollama provider at `http://localhost:11434`
- **THEN** the AI settings and every agent's Setup warn that personal-agents cannot reach `localhost`, and suggest an address on the shared network, such as `http://ollama:11434`

### Requirement: Host refused by personal-agents
When personal-agents refuses a run start because the provider's host is not on its allowlist (`AGENTS_ALLOWED_PROVIDER_HOSTS`), Flowplan SHALL show the person a message that names the host and says it must be allowed in personal-agents. A background job SHALL record the run with that message and SHALL NOT retry.

#### Scenario: Host not on the allowlist
- **WHEN** the instance provider is `https://llm.example.org/v1` and personal-agents refuses `llm.example.org`
- **THEN** the person sees "personal-agents does not allow llm.example.org. Add it to AGENTS_ALLOWED_PROVIDER_HOSTS of personal-agents, or use another provider address.", and nothing is recorded as started

### Requirement: Runs interrupted by a runtime restart
personal-agents does not keep the key, so a run it lost in a restart (status `error` "runtime restarted", or unknown with 404) SHALL never be resumed. Flowplan SHALL record that run as interrupted. A background job SHALL start a fresh run with a new run ID and the provider resolved again, within its attempt limit, unless the lost run already made a change; then the job SHALL fail with that reason. A chat run SHALL end with a message asking the person to send again.

#### Scenario: Schedule run during a runtime redeploy
- **WHEN** personal-agents is redeployed while a scheduled run that only read pages is running
- **THEN** the run is recorded as interrupted, a new run with a new ID and the provider starts for the same job, and Activity shows both

#### Scenario: Interrupted after a change
- **WHEN** a workflow step's run that already created a record (an Allowed change) is lost in a runtime restart
- **THEN** no new run starts, and the job fails with "Interrupted by a restart of personal-agents after it made changes"

#### Scenario: Chat run during a redeploy
- **WHEN** personal-agents restarts while answering a person in chat
- **THEN** the person sees that the answer was interrupted by a restart and can send the message again

### Requirement: Old runtime model ids are mapped
An agent model stored in personal-agents' format (`<provider>:<model>`) SHALL be read as the provider kind and model of the AI settings: `google` is `gemini`, while `anthropic`, `openai` and `ollama` keep their names, and only the first colon separates the two. A mapped model that is an active entry of "Models for agents" SHALL be used. Any other SHALL fall back to the default model for agents, with Setup's warning.

#### Scenario: Gemini agent after the upgrade
- **WHEN** an agent stored with `google:gemini-flash-lite-latest` runs on an instance whose Gemini provider lists `gemini-flash-lite-latest` among the models for agents
- **THEN** the run uses `gemini-flash-lite-latest`, and Setup shows it selected without a warning

#### Scenario: Old model not offered
- **WHEN** an agent stored with `ollama:qwen3:8b` runs on an instance whose provider is Anthropic
- **THEN** the run uses the default model for agents, and Setup warns that `qwen3:8b` is no longer offered
