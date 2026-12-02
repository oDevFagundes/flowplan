# Spec Delta

## Purpose

Defines the ways an agent is started other than from its own page: mentions in comments, the Ask AI panel, schedules, a workflow step and outside AI clients over MCP, and whose rights each of them uses.

## ADDED Requirements

### Requirement: Mention in a comment
When the mentions trigger is on, a person who may use an active agent SHALL be able to mention its handle in a comment on a page or record in the agent's context. The agent SHALL run as the person who mentioned it, with the comment thread and the page as its starting context. Changes it suggests SHALL be shown only to that person to apply.

#### Scenario: Reply in the thread
- **WHEN** a member writes "@release-qa is DEF-209 still blocking TC-19?" in a comment on the Defects database
- **THEN** a reply from "Release QA assistant for <member>" appears in that thread, and a run with trigger "Mention" is recorded

#### Scenario: Page outside the context
- **WHEN** an agent is mentioned on a page outside its context
- **THEN** it does not run, and the mention shows a note that the page is outside the agent's context

#### Scenario: Person may not use the agent
- **WHEN** a person who may not use the agent mentions it
- **THEN** it does not run, and the person sees why

### Requirement: Who sees a mention reply
When everything a mention run read (pages, records, search snippets) can also be read by everyone who can read the thread, the agent SHALL reply in the thread. Otherwise it SHALL answer only the person who mentioned it: the answer SHALL go to that person's conversation with the agent, the person SHALL be notified, and the thread SHALL get only a note that the answer was sent privately, with no content from the answer.

#### Scenario: Private answer
- **WHEN** Paulo mentions an agent in a thread that Jonas can read, and the run reads a page Paulo may read but Jonas may not
- **THEN** the thread shows only "Answered Paulo privately", and Paulo gets the full answer in his conversation with the agent and a notification

#### Scenario: Everything visible to the thread's readers
- **WHEN** a mention run reads only pages that everyone who can read the thread may read
- **THEN** the answer is posted in the thread

### Requirement: Several agents in one comment
A comment SHALL be able to mention up to 3 agents. Each SHALL be checked, run and reply on its own, and the failure of one SHALL not stop the others. Mentions beyond the third agent SHALL not run, and the person SHALL be told why.

#### Scenario: Two agents
- **WHEN** a member writes "@release-qa @req-review check TC-12"
- **THEN** two runs with trigger "Mention" are recorded and each agent replies on its own

#### Scenario: Too many agents
- **WHEN** a comment mentions four agents
- **THEN** the first three run, and the person sees that the fourth was not started because of the limit

### Requirement: Agents never start agents
A comment or reply written by an agent SHALL never start an agent run, even when it contains an agent's handle. A handle in text written by an agent SHALL not become a mention.

#### Scenario: Agent writes a handle
- **WHEN** an agent's reply contains "@req-review"
- **THEN** no run starts, and the text shows as plain text

### Requirement: Editing a comment with a mention
Editing a comment that mentions an agent SHALL not run the agent again by itself. After saving, the editor SHALL be asked whether to send the edited comment to each mentioned agent again. When they confirm, a new run SHALL reply, and earlier replies SHALL stay.

#### Scenario: Send again
- **WHEN** a member edits a comment that mentioned "@release-qa" and confirms "Send to Release QA assistant again?"
- **THEN** a new run replies to the edited comment, and the earlier reply stays

#### Scenario: Don't send again
- **WHEN** a member edits such a comment and declines
- **THEN** no run starts

### Requirement: Agents in the Ask AI panel
The Ask AI panel SHALL offer the active agents a person may use whose context includes the open page. Talking to an agent there SHALL behave as on its page, and the conversation SHALL be the same one shown on the agent page.

#### Scenario: Pick an agent in Ask AI
- **WHEN** a person opens Ask AI on the "Complaints test plan" page and picks "Release QA assistant"
- **THEN** the answer uses that agent's instructions, tools and context, and the conversation appears on the agent's Chat tab

#### Scenario: No agent for this page
- **WHEN** the workspace has an active agent the person may use, but its context does not include the open page
- **THEN** Ask AI shows a short note that no agent works on this page and that the agent's context is set in its Setup, and lists no agent; with no such agent in the workspace, or agents off for the person, it shows neither

### Requirement: Schedule
When the schedule trigger is on, an active agent SHALL run at the times set (daily, weekdays, weekly or a cron expression, in the agent's time zone) with a fixed task text. A scheduled run SHALL act as the agent's owner, limited to the agent's context. In a scheduled run, change tools set to Ask first SHALL leave their changes as suggestions waiting in the Activity tab, and only tools set to Allowed SHALL change anything.

#### Scenario: Morning summary
- **WHEN** an agent scheduled for weekdays 08:00 with the task "Summarize last night's run in Release 1.6 notes" runs, and Write pages is Allowed
- **THEN** it appends the summary to that page as its owner, and the run is recorded with trigger "Schedule"

#### Scenario: Ask first without a person
- **WHEN** a scheduled run calls a tool set to Ask first
- **THEN** nothing changes, the suggestion waits in the Activity tab, and the owner gets a notification that suggestions are waiting

#### Scenario: Owner lost access
- **WHEN** the owner no longer has edit access to the agent's space at the scheduled time
- **THEN** the run does not start, the agent is paused, and the space's owners are notified

### Requirement: Missed schedules
A scheduled run missed while the instance was down SHALL run once when it is back, not once per missed time, and the same scheduled time SHALL never run twice.

#### Scenario: Instance down overnight
- **WHEN** the instance was down at 08:00 on two days and comes back
- **THEN** the agent runs once, for the latest missed time

### Requirement: Workflow step
Workflows SHALL offer an "Ask agent" step that sends a task text, with placeholders filled from earlier steps, to an active agent in the same workspace, waits for its answer and passes the answer, the suggestions and the changes made on to later steps. The step SHALL act as the person the workflow runs as. Workflow test runs SHALL call the agent with change tools treated as Ask first.

#### Scenario: After a test import
- **WHEN** a workflow triggered by a new test run calls "Ask agent" with "Draft defects for new failures in {{run.name}}"
- **THEN** the agent answers, its suggested defects are available to the next step, and the run is recorded with trigger "Workflow"

#### Scenario: Test run of the workflow
- **WHEN** an editor tests that workflow
- **THEN** the agent answers but makes no change, even for tools set to Allowed

### Requirement: Agents over MCP
When the MCP trigger is on, the MCP server SHALL offer an active agent a person may use as a prompt named after its handle and through a tool `ask_agent` (agent and message). The agent SHALL act as the token's person, with the token's scope: a read token SHALL make every change tool Off for that run. The MCP server SHALL also offer read tools to list agents and read their runs, and a save tool that keeps the agent a Draft.

#### Scenario: Read token
- **WHEN** an outside client with a read token calls `ask_agent` on an agent whose record tools are Allowed
- **THEN** the agent answers using read tools only, and the run is recorded with trigger "MCP"

#### Scenario: MCP trigger off
- **WHEN** the MCP trigger of an agent is off
- **THEN** it is not listed as a prompt and `ask_agent` refuses it
