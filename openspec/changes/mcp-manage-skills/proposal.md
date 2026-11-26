# Proposal

## Why

Today, skills can only be written in Settings → Skills. Through the Flowplan MCP server, an AI client can use skills (`prompts/list`, `prompts/get`, `list_skills`, `get_skill`) but can't create one. Workspace owners want to draft and refine skills from Claude ("turn what we just did into a skill") without copying text into the screen. Skill text reaches other people's AI assistants as their own instruction. So an AI must never be able to put a skill in front of other people on its own, for example after a prompt injection in a page it read.

## What Changes

- New MCP write tool **`save_skill`**: creates a skill, or changes one the person manages. It takes the same fields and follows the same rules as the screen: name, title, description, body, arguments, workspaces and access. It is available only to workspace owners and administrators.
- New MCP write tool **`delete_skill`**: deletes a skill the person manages. It is marked as destructive, so the client asks for confirmation.
- New MCP read tool **`list_manageable_skills`**: for one workspace, returns the skills the person manages, including drafts, and the workspaces, people and groups they can choose for a skill's workspaces and access. The AI needs these IDs to call `save_skill`.
- **Skills saved through an API token are always drafts.** This covers the MCP server, personal API tokens and Keycloak MCP tokens. A skill only becomes Active when an owner sets it in Settings → Skills while signed in with a browser session. Changing an active skill through a token puts it back to Draft, so a changed text never goes out to people unreviewed.
  - **BREAKING** for `POST /api/command` `skill.save` and `skill.restore` with an API token: these were added in the same uncommitted Skills change, so no released client depends on them. `status: "active"` is now saved as `draft`.
- The audit log entry for a save made with a token says so, for example `review-pr v3 (draft, via API token)`.
- In Settings → Skills, a draft whose last version was saved through a token shows that it came from an AI or API client and is waiting for review.

## Capabilities

### New Capabilities

- `skills/mcp-skill-management`: how AI clients create, change, list and delete skills through the MCP server and API tokens, including the rule that token-saved skills stay drafts until a person activates them in the browser.

### Modified Capabilities

(none. The `openspec/specs/` folder has no specs yet, and the Skills feature itself isn't specified there.)

## Impact

- `lib/mcp.ts`: three new tools in the tool list; the server instructions mention them.
- `lib/skills.ts`: `saveSkill` and `restoreSkillVersion` force `draft` for token requests (`user.apiScope` set); the audit detail notes the token; versions record the source.
- `lib/db.ts` and `lib/db-driver/postgres-schema.json`: `skill_versions` gets a `source` column (`"browser"` or `"token"`) for the review hint.
- `components/settings/user/skills.tsx`: the "saved by an AI or API client, review before activating" hint on drafts.
- `lib/instance-modules.ts`: the new tool names fall under the `skills` feature module (`toolModule`).
- `sdk/typescript/flowplan.ts`, `sdk/python/flowplan_client.py`, `lib/openapi.ts`: document that token saves are drafts.
- Locales (en, de, fr, ru, zh): new strings.
- Tests: `tests/skills.test.ts`, `tests/mcp-write-tools.test.ts`, `tests/browser/skills.spec.ts`.
