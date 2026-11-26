# skills/mcp-skill-management Specification

## Purpose

Lets AI clients connected to the Flowplan MCP server create, change, list and delete skills for the people allowed to manage them. Skills saved this way stay drafts until a person activates them in the browser.

## Requirements

### Requirement: Create a skill through MCP
The MCP server SHALL offer a write tool `save_skill`. Without a skill ID, it creates a skill from name, title, description, body, arguments, workspace IDs and access list, with the same validation as Settings → Skills. It SHALL return the skill's ID, version, status and the slash name it will have once active.

#### Scenario: Owner creates a skill
- **WHEN** an owner of workspace W, connected with a write token, calls `save_skill` with name `review-pr`, a body and workspace W
- **THEN** a skill `review-pr` exists in W at version 1 with status `draft`
- **AND** the answer contains its ID, version 1 and status `draft`

#### Scenario: Invalid input is refused
- **WHEN** `save_skill` is called with the name `Review PR` (uppercase and a space) or with no workspace
- **THEN** the tool returns an error naming the invalid field and no skill is saved

#### Scenario: Name already used in the workspace
- **WHEN** `save_skill` creates a skill named `review-pr` in a workspace that already has one with that name
- **THEN** the tool returns an error saying the name is taken and no skill is saved

### Requirement: Change a skill through MCP
With a skill ID, `save_skill` SHALL replace that skill's fields, raise its version by one and keep the previous version in its history. Only someone who may manage the skill on the screen (an administrator, or an owner of every workspace it is offered in) SHALL be allowed to change it.

#### Scenario: Owner changes a skill
- **WHEN** the owner calls `save_skill` with the ID of skill `review-pr` (version 2) and a new body
- **THEN** the skill has the new body at version 3
- **AND** version 2 is still listed in its history in Settings → Skills

#### Scenario: Owner of only one of its workspaces
- **WHEN** a person who owns workspace A but is only a member of workspace B calls `save_skill` for a skill offered in A and B
- **THEN** the tool returns a permission error and the skill is unchanged

### Requirement: Skills saved with a token stay drafts
A skill created or changed with an API token (MCP server, personal API token, or Keycloak MCP token) SHALL be saved with status `draft`, whatever status the request asks for. Only a person signed in with a browser session SHALL be able to set a skill to `active`.

#### Scenario: AI asks for an active skill
- **WHEN** `save_skill` is called with `status: "active"`
- **THEN** the skill is saved with status `draft`
- **AND** the answer says it is a draft that an owner must activate in Settings → Skills

#### Scenario: AI changes an active skill
- **GIVEN** skill `review-pr` is active and appears as `/mcp__flowplan__review-pr` for members
- **WHEN** `save_skill` changes its body through MCP
- **THEN** the skill becomes `draft` and no longer appears in other people's `prompts/list` or `list_skills`
- **AND** it appears again only after an owner activates it in Settings → Skills

#### Scenario: Token through the REST API
- **WHEN** a script calls `POST /api/command` with action `skill.save` or `skill.restore` and `status: "active"`, using a personal API token
- **THEN** the skill is saved as `draft`

#### Scenario: Owner activates in the browser
- **WHEN** an owner signed in with a browser session sets the draft to Active in Settings → Skills
- **THEN** the skill becomes active and appears to the people it is meant for

### Requirement: Token saves are marked for review
Every save made with an API token SHALL be recorded in the audit log as coming from an API token. Settings → Skills SHALL show on such a draft that its latest version came from an AI or API client and needs review before activating.

#### Scenario: Audit entry
- **WHEN** `save_skill` saves version 3 of `review-pr`
- **THEN** the audit log has a `skill.update` entry by that person that mentions the API token

#### Scenario: Review hint in the screen
- **WHEN** an owner opens a skill in Settings → Skills whose latest version was saved through MCP
- **THEN** the editor shows a notice that an AI or API client wrote this version and it should be reviewed before activating

### Requirement: Delete a skill through MCP
The MCP server SHALL offer a write tool `delete_skill` that deletes a skill the person may manage. The tool SHALL be marked destructive for the client.

#### Scenario: Owner deletes a skill
- **WHEN** the owner calls `delete_skill` with the ID of `review-pr`
- **THEN** the skill no longer exists, no longer appears in `prompts/list`, and the deletion is in the audit log

#### Scenario: Not allowed
- **WHEN** a member who doesn't manage the skill calls `delete_skill`
- **THEN** the tool returns a permission error and the skill still exists

#### Scenario: Marked destructive
- **WHEN** a client lists the tools
- **THEN** `delete_skill` carries `destructiveHint: true`

### Requirement: List manageable skills and choices through MCP
The MCP server SHALL offer a read tool `list_manageable_skills` that, for one workspace, returns the skills the person may manage there, including drafts, with their full fields, versions and workspaces. It SHALL also return the workspaces, people and groups the person may choose for a skill's workspaces and access.

#### Scenario: Owner lists skills and choices
- **WHEN** an owner of W calls `list_manageable_skills` for W
- **THEN** the answer lists W's skills that person manages, drafts included, each with ID, name, status, version, body, arguments, workspaces and access
- **AND** it lists the workspaces they own, the people and groups of those workspaces, and the directory groups, with IDs usable in `save_skill`

#### Scenario: A member who isn't an owner
- **WHEN** a member of W who owns no workspace calls `list_manageable_skills` for W
- **THEN** the answer has no skills to manage and no choices, and does not reveal other people's drafts or access lists

### Requirement: Write tools need a write token and owner rights
`save_skill` and `delete_skill` SHALL be refused for read-only tokens, in the demo and for people who own none of the skill's workspaces and are not administrators, with the same messages as the screen.

#### Scenario: Read-only token
- **WHEN** `save_skill` is called with a read-only token
- **THEN** the tool returns the read-only error and nothing is saved

#### Scenario: Member without ownership
- **WHEN** a member who owns no workspace calls `save_skill` to create a skill in W
- **THEN** the tool returns the error that only workspace owners offer skills and nothing is saved

### Requirement: Tools follow the Skills feature switch
When the Skills feature module is switched off for the instance, `save_skill`, `delete_skill` and `list_manageable_skills` SHALL be left out of the tool list and refused when called, like the other skill tools.

#### Scenario: Feature off
- **WHEN** an administrator switches off Skills and a client calls `save_skill`
- **THEN** the tool returns the "Skills are switched off on this instance" error and nothing is saved
