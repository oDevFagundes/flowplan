# Spec Delta

## Purpose

Lets a team keep an AI assistant of its own as a page in a space: with a name, standing instructions, a context it may read, a model and the tools it may use, set up once and shared with the space.

## ADDED Requirements

### Requirement: Create an agent page
A person who may create pages in a space SHALL be able to create an agent from the New menu. A new agent SHALL get a name, an empty description, a mention handle made from the name, the whole space as its context, the instance's default model, read tools Allowed, change tools Ask first, run tools Off, and only chat as its trigger. It SHALL start as a draft owned by the person who created it.

#### Scenario: New agent from the menu
- **WHEN** an editor of the space "Complaints app" chooses New → Agent and names it "Release QA assistant"
- **THEN** a page of kind agent appears in the space's tree with the robot icon, its Setup tab opens, its handle is `@release-qa-assistant`, and its status is Draft

#### Scenario: Reader cannot create
- **WHEN** a person with read access to the space opens the New menu
- **THEN** Agent is not offered, and a create request through the API is refused with 403

### Requirement: Agent pages behave like other pages
An agent page SHALL move, be shared with people and groups, go to the trash, be restored, be archived and be deleted for good like other pages. Its conversations and runs SHALL go with it. Duplicating it SHALL copy its setup without its conversations and runs, as a draft.

#### Scenario: Trash and restore
- **WHEN** an agent is moved to the trash and later restored
- **THEN** it cannot be used while in the trash, and after restoring it has its setup, conversations and runs again

#### Scenario: Duplicate
- **WHEN** a person duplicates an active agent
- **THEN** the copy has the same instructions, context, model and tools, no conversations or runs, and status Draft

### Requirement: Identity and mention handle
An agent SHALL have a name (1–120 characters), a description (up to 500 characters) and a mention handle that is unique among the agents of its workspace, made of lowercase letters, digits and hyphens (2–40 characters).

#### Scenario: Handle taken
- **WHEN** a person saves an agent with the handle `@release-qa` while another agent in the workspace has it
- **THEN** the save is refused with a message naming the conflict, and nothing changes

### Requirement: Renaming an agent
Changing an agent's name SHALL not change its handle. Mentions, replies, workflow steps, schedules and the Ask AI panel SHALL refer to the agent by its page, so they SHALL show its current name and handle after a change. Name and handle changes SHALL be kept in the agent's versions.

#### Scenario: Name changes
- **WHEN** an editor renames "Release QA assistant" to "QA helper"
- **THEN** the handle stays `@release-qa`, and earlier replies show "QA helper for <person>"

#### Scenario: Deleted agent
- **WHEN** an agent is deleted
- **THEN** earlier mentions show `@release-qa (deleted)` without a link, and its replies stay with the last name it had

### Requirement: Changing the handle
When the handle changes, the old handle SHALL stay reserved for that agent in the workspace for 90 days, and the mention list SHALL show "renamed to @<new handle>" when someone types the old one. Before saving a new handle, Setup SHALL warn that the MCP prompt name changes.

#### Scenario: Handle changes
- **WHEN** an editor changes the handle from `@release-qa` to `@qa`
- **THEN** earlier comments that mentioned it show `@qa` and still open the agent, the MCP prompt becomes `/mcp__flowplan__qa`, and typing `@release-qa` shows "renamed to @qa"

#### Scenario: Old handle reserved
- **WHEN** within 90 days another agent in the workspace is saved with the handle `@release-qa`
- **THEN** the save is refused with a message that the handle was used by "QA helper" until recently

### Requirement: Instructions with versions
An agent's instructions SHALL be Markdown of up to 20,000 characters. Every save SHALL keep the previous setup as a version with who saved it, when and from where (browser or API token). A person who may edit the agent SHALL be able to view and restore an earlier version.

#### Scenario: Restore an earlier version
- **WHEN** an editor restores version 3 of an agent whose current version is 5
- **THEN** the agent's setup equals version 3, and a version 6 records the restore

### Requirement: Skills in instructions
Instructions SHALL be able to name skills by their slash name. While answering, the agent SHALL be able to load a named skill the person talking to it may use. A skill the person may not use, or that is switched off, SHALL NOT be loaded.

#### Scenario: Skill not available to the person
- **WHEN** the instructions name `/release-readiness` and the person talking to the agent has no access to that skill
- **THEN** the agent answers without it and its step list shows that the skill was not available

### Requirement: Context scope
An agent's context SHALL be one of: the whole space it lives in, selected pages and databases with their subpages, or its space plus other spaces of the same workspace. The context SHALL never reach outside the agent's workspace. Pages added later to an included space or page SHALL be part of the context.

#### Scenario: Selected pages
- **WHEN** an agent's context is the pages "Complaints test plan" and "Defects" and it is asked about "Release 1.6 notes"
- **THEN** it finds nothing in that page, and its answer says the page is outside its context

#### Scenario: Other workspace
- **WHEN** a person tries to add a space of another workspace to an agent's context
- **THEN** the save is refused

### Requirement: Model and limits
An agent SHALL use a model from the list personal-agents offers (`GET /models`), or the runtime's default model when none is chosen. It SHALL have a step limit of 5, 10 or 25 tool calls per answer (default 10). When the chosen model is no longer offered, the agent SHALL fall back to the runtime's default model and Setup SHALL say so.

#### Scenario: Model removed
- **WHEN** personal-agents no longer offers the model an agent was set up with
- **THEN** the agent answers with the runtime's default model and its Setup shows a warning naming the missing model

### Requirement: Tool modes
Tools SHALL come in groups: Read (search and read pages, query databases, test runs and reports), Change (create and update records, write pages, comment) and Run (start workflows). Each group SHALL have a mode: Off, Ask first or Allowed. Read groups SHALL offer only Off and Allowed. Tools of a switched-off feature module SHALL not be offered.

#### Scenario: Test plans module off
- **WHEN** the test plans module is switched off for the instance
- **THEN** the "Test runs and reports" group is not shown in Setup and the agent cannot call its tools

### Requirement: Who may use an agent
An agent SHALL be usable by everyone with read access to its page, or only by editors of its space, or by selected people and groups. Editing its setup SHALL need edit access to its page. Guests SHALL be able to use an agent only when the instance allows AI for guests.

#### Scenario: Not among the selected people
- **WHEN** an agent is limited to the group "QA" and a member outside that group opens its page
- **THEN** they can see its description and Setup (read only) but the chat box is disabled with a note naming who may use it

### Requirement: Drafts and activation
An agent SHALL be Draft, Active or Paused. Only an Active agent SHALL answer anyone but its editors and run on triggers. Editors SHALL be able to test a Draft in its chat. A setup saved with an API token SHALL always be saved as Draft, and only a person signed in with a browser SHALL be able to activate it.

#### Scenario: Saved over MCP
- **WHEN** an AI client changes an active agent's instructions with an API token
- **THEN** the agent becomes Draft, stops answering other people and running on triggers, and Setup shows that the latest version came from an API client and needs review

#### Scenario: Pause
- **WHEN** an editor pauses an active agent
- **THEN** its schedule and mentions stop, its chat answers only editors, and its conversations stay readable

### Requirement: Feature module
Administrators SHALL be able to switch agents off for the instance. While off, no agent SHALL answer or run, Agent SHALL not be offered in the New menu, agent tools SHALL be missing from the MCP server, and existing agent pages SHALL stay readable with a note that agents are switched off.

#### Scenario: Module off
- **WHEN** an administrator switches the agents module off
- **THEN** opening an agent page shows its setup and past conversations read only, with the note, and a chat request is refused
