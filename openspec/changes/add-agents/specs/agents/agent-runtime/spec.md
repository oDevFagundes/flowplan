# Spec Delta

## Purpose

Flowplan's side of the connection to personal-agents, the internal app that executes agent runs: run tokens, what Flowplan's MCP server offers and checks for them, and how Flowplan starts and follows runs. The runtime API itself is specified in personal-agents (`add-agent-runtime`).

## ADDED Requirements

### Requirement: Run tokens
For every run, Flowplan SHALL mint a run token that names the run, the acting person, the agent and its version, and the token scope. It SHALL store only the token's hash, and the token SHALL stop working when the run ends, when Flowplan stops the run, or 15 minutes after it was minted, whichever comes first. A run token SHALL never carry administration rights.

#### Scenario: Run ends
- **WHEN** Flowplan receives `done` for a run
- **THEN** that run's token is revoked, and a later MCP request with it gets 401

#### Scenario: Token older than 15 minutes
- **WHEN** a run token is used 16 minutes after it was minted
- **THEN** the request is refused with 401

### Requirement: Run tokens only from the internal network
Flowplan's MCP endpoint SHALL accept a run token only on requests that reach it directly on the internal network, and SHALL refuse it on requests that came through the public proxy.

#### Scenario: Run token from the internet
- **WHEN** someone sends a valid run token to `https://flowplan.odevfagundes.com/api/mcp`
- **THEN** the request is refused, and the attempt is logged

### Requirement: Tool list for a run token
For a run token, `tools/list` SHALL return only the tools of the agent's groups that are not Off, allowed by the instance's modules, the acting person's rights, the token scope and the trigger. A read scope SHALL make every change group Off.

#### Scenario: Off group missing
- **WHEN** "Start workflows" is Off for an agent and its run calls `tools/list`
- **THEN** `run_workflow` is not in the list

#### Scenario: Read scope
- **WHEN** a run started from an MCP client with a read token calls `tools/list`
- **THEN** only read tools are listed

### Requirement: Tool calls with a run token
For a run token, `tools/call` SHALL refuse a tool that is not in the run's tool list, arguments that fail the tool's schema, and pages or records outside the agent's context, telling the model why. Allowed and read tools SHALL run as the acting person. Every result SHALL pass the AI filter and the context scope, be framed as data and be capped at 20,000 characters before it leaves Flowplan.

#### Scenario: Page outside the context
- **WHEN** a run calls `read_page` for a page outside the agent's context
- **THEN** the call is refused with "outside this agent's context", and nothing of the page is returned

#### Scenario: Page locked for AI
- **WHEN** a run's search would match a page marked "Locked for AI"
- **THEN** the page is missing from the result

### Requirement: Ask-first results are marked
For a tool set to Ask first, `tools/call` SHALL store a suggestion without changing anything and answer with a result that tells the model the change waits for a person and carries `structuredContent.flowplanSuggestion = { id, summary }`, where `id` is the stored suggestion's ID and `summary` one line describing the change.

#### Scenario: Create record asks first
- **WHEN** a run calls `create_record` and "Create and update records" is Ask first
- **THEN** no record is created, a suggestion is stored, and the result carries `flowplanSuggestion` with its ID

### Requirement: Flowplan's own record of a run
Flowplan SHALL record every tool call it served for a run token: tool, input, mode, outcome and the IDs of the pages and records it returned. The Activity tab, the audit entry, citation checks and the mention-visibility check SHALL use this record and SHALL not rely on events reported by the runtime.

#### Scenario: Runtime reports a call Flowplan did not serve
- **WHEN** the runtime's events mention a tool call that Flowplan has no record of
- **THEN** the Activity tab shows only the calls Flowplan served

### Requirement: Starting and following runs
Flowplan SHALL check access, the AI switches, quotas and limits before starting a run, and SHALL start it on personal-agents with the agent's setup, the conversation, a context description and the run token. It SHALL follow the run's events, resume them after a dropped connection without starting the run again, store the answer, and count the reported tokens against the AI quota. When personal-agents can't be reached, starting a run SHALL be refused with "agents are unavailable".

#### Scenario: Quota used up
- **WHEN** a person whose AI quota is used up sends a message to an agent
- **THEN** the message is refused with the quota message, and no run is started on personal-agents

#### Scenario: Runtime unreachable
- **WHEN** personal-agents does not answer when a person sends a message
- **THEN** the person sees "agents are unavailable, try again later", and no run is recorded as started

#### Scenario: Follower loses its connection
- **WHEN** Flowplan's connection to a run's events drops after event 12
- **THEN** Flowplan reconnects from event 13, and the answer is stored once and complete
