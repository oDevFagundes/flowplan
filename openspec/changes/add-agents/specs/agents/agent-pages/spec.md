# Spec Delta

## Purpose

Lets a team keep an AI assistant of its own as a page in a space: with a name, standing instructions, a context it may read, a model and the tools it may use, set up once and shared with the space.

## ADDED Requirements

### Requirement: Create an agent page
A person who may create pages in a space SHALL be able to create an agent from the New menu. A new agent SHALL get a name (the one typed, or "New agent"), an empty description, a mention handle made from the name, the whole space as its context, the instance's default model, read tools Allowed, change tools Ask first, run tools Off, and only chat as its trigger. It SHALL start as a draft owned by the person who created it.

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
An agent SHALL have a name (1–120 characters, any characters; the name is the page's title) and a description (up to 500 characters). Its mention handle SHALL always be made from its name and SHALL never be edited on its own. A handle SHALL be unique among the agents of its workspace and SHALL have at least 2 characters. Setup SHALL show the handle read only below the name and update it while the person types.

#### Scenario: Handle taken
- **WHEN** an editor saves an agent named "QA" while another agent in the workspace has the handle `@qa`
- **THEN** the save is refused with "Another agent is already called @qa.", and nothing changes

#### Scenario: Name too short for a handle
- **WHEN** an editor saves an agent named "🤖" or "!!"
- **THEN** the save is refused with a message that the name needs at least two letters or digits, and nothing changes

### Requirement: Handle made from the name
The handle SHALL be the name lowercased, with ä, ö, ü and ß as ae, oe, ue and ss and other accents dropped (é becomes e); spaces, underscores and every other character outside a–z and 0–9 SHALL become hyphens, repeated hyphens one, and hyphens at either end SHALL be dropped. It SHALL be cut to at most 40 characters, at a hyphen where possible, keeping a trailing number.

#### Scenario: Handle made from the name
- **WHEN** an editor names an agent "Release QA assistant"
- **THEN** its handle is `@release-qa-assistant`

#### Scenario: Umlauts and other characters
- **WHEN** an editor names an agent "Prüfer (Testläufe)"
- **THEN** its handle is `@pruefer-testlaeufe`

### Requirement: Numbered names when creating
Creating an agent with a typed name whose handle is taken or too short SHALL be refused like a rename. When the handle of the default name, of a duplicate ("<name> (copy)") or of an imported agent is taken, the name and the handle SHALL both get the next free number ("New agent 2", `@new-agent-2`).

#### Scenario: New agent with the default name
- **WHEN** an editor creates an agent from the New menu without typing a name, and another agent already has the handle `@new-agent`
- **THEN** the new agent is named "New agent 2" with the handle `@new-agent-2`, so name and handle still match

### Requirement: Renaming an agent
Every change of an agent's name SHALL change its handle to the one made from the new name, whichever way it is made: Setup, the page header or tree, the API or MCP, or restoring a version. A rename whose handle is too short or taken SHALL be refused. A rename through the API or MCP SHALL keep the agent's status. Mentions, replies and other references SHALL point to the agent's page and show its current name and handle. Name and handle changes SHALL be kept in the agent's versions.

#### Scenario: Name changes the handle
- **WHEN** an editor renames "Release QA assistant" to "QA helper"
- **THEN** the handle becomes `@qa-helper`, the change is kept as a version, and earlier replies show "QA helper for <person>"

#### Scenario: Rename through the page title
- **WHEN** an editor renames the agent page in the page tree, or an API client changes its title, to "QA helper"
- **THEN** the handle becomes `@qa-helper` as if the name had been saved in Setup

#### Scenario: Deleted agent
- **WHEN** an agent is deleted
- **THEN** earlier mentions show `@release-qa (deleted)` without a link, and its replies stay with the last name it had

### Requirement: Changing the handle
When a rename changes the handle of an active or paused agent, the old handle SHALL stay reserved for that agent in the workspace for 90 days, and the mention list SHALL show "renamed to @<new handle>" when someone types it. A draft that was never activated, or a handle held for less than 10 minutes, SHALL reserve nothing. Before saving such a rename, Setup SHALL warn that the mention and the MCP prompt name (`/mcp__flowplan__<handle>`) change and that the old handle stays reserved.

#### Scenario: Active agent renamed
- **WHEN** an editor renames the active agent "Release QA" (`@release-qa`, held for weeks) to "QA"
- **THEN** earlier comments that mentioned it show `@qa` and still open the agent, the MCP prompt becomes `/mcp__flowplan__qa`, and typing `@release-qa` shows "renamed to @qa"

#### Scenario: Draft renamed
- **WHEN** an editor renames a draft that was never activated from "Release QA" to "QA"
- **THEN** its handle becomes `@qa`, and `@release-qa` is free for any agent at once

#### Scenario: Old handle reserved
- **WHEN** within 90 days another agent in the workspace is renamed to "Release QA"
- **THEN** the save is refused with a message that the handle was used by "QA" until recently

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
