# Design

## Context

See proposal.md (Why) and `specs/skills/mcp-skill-management/spec.md` for the requirements.

Current state, as of the uncommitted Skills change:

- `lib/skills.ts` holds all skill rules: `saveSkill` (create or change, validation via `skillInput`, owner checks in `mayManageSkill` and `checkPlaces`, versions, audit), `deleteSkill`, `restoreSkillVersion` and `skillSettings` (the screen's data for one workspace: skills, versions, workspaces, people and groups to choose).
- `POST /api/command` dispatches `skill.save`, `skill.delete` and `skill.restore` (`lib/api.ts`) inside the command transaction.
- MCP write tools don't touch the database themselves. They call `command(user, { action, … })` (for example `saveCollection` in `lib/mcp.ts`), so they get the same transaction, rate limits and audit as the browser.
- `callTool` refuses write tools for non-`write` tokens. `tools/list` hides tools whose feature module is off, through `toolModule(name)` in `lib/instance-modules.ts`, which maps names matching `(^|_)skills?$` to `skills`.
- Token requests carry `user.apiScope` (`read`, `write` or `clipper`). This applies to personal API tokens and to Keycloak MCP tokens (`lib/mcp-oauth.ts`). Browser sessions have no `apiScope`.
- The skill tables haven't been released (not committed or deployed), but local dev and Podman databases may already have them.

## Goals / Non-Goals

**Goals:**
- MCP tools that are thin wrappers over the existing commands, so the screen and MCP can't drift apart in their rules.
- One place that enforces "token saves are drafts", covering MCP and REST alike.

**Non-Goals:**
- Version history and restore over MCP. These stay in the screen; `skill.restore` with a token still works but saves a draft.
- Bulk import or export, or `SKILL.md` files.
- A separate approval workflow (reviewers or requests). Activating in the screen is the review.

## Decisions

### 1. Enforce drafts in `saveSkill`, not in the MCP tool
`saveSkill` sets `status = "draft"` whenever `user.apiScope` is set. `restoreSkillVersion` goes through `saveSkill`, so it's covered too.
- *Alternative:* force `draft` only in the MCP tool. That was rejected because the same write token can call `POST /api/command` directly (the SDKs do), which would bypass the rule. The prompt-injection risk is about tokens held by AI clients, not about the MCP protocol itself.
- *Effect:* the SDKs can no longer activate skills. This is acceptable because the feature is unreleased; the SDK docs and OpenAPI description say so.

### 2. Record where a version came from
Add `source TEXT NOT NULL DEFAULT 'browser'` to `skill_versions`, with the values `browser` and `token`. The screen reads the latest version's source to show the review notice, and `skillSettings` returns it with each version.
- Add it to the `CREATE TABLE` statement, plus a guarded `ALTER TABLE … ADD COLUMN` (the `PRAGMA table_info` pattern used for `templates` in `lib/db.ts`) so existing local databases pick it up. Regenerate `lib/db-driver/postgres-schema.json` with the existing schema script.
- *Alternative:* derive the source from the audit log. That was rejected: it's a separate table and a slower lookup, and it's pruned on its own schedule.
- The audit detail gets `, via API token` for token saves (for example `review-pr v3 (draft, via API token)`).

### 3. Three tools, all named to fall under the `skills` module
| Tool | write | destructive | Calls |
|---|---|---|---|
| `save_skill` | yes | no | `command(user, { action: "skill.save", … })` |
| `delete_skill` | yes | yes | `command(user, { action: "skill.delete", id })` |
| `list_manageable_skills` | no | no | `skillSettings(user, workspaceId)`, filtered to `manage: true` skills |

- All three names end in `_skill` or `_skills`, so `toolModule` puts them under `skills` with no change to the mapping, and they disappear when the module is off.
- The `save_skill` input mirrors `skillInput`, using the MCP naming style (`skillId` instead of `id`, `workspaceIds`, `access`). Its description says skills are always saved as drafts and must be activated by an owner in Settings → Skills, and that access entries take `user:<id>`, group IDs or directory group keys from `list_manageable_skills`.
- The `save_skill` answer: `{ id, version, status: "draft", slashName, note }`. `slashName` is `mcp__flowplan__<name>` as it will appear once active; `note` tells the AI to ask the user to activate it in the screen.
- `list_manageable_skills` returns `{ skills, workspaces, people, groups }`. It leaves out skills the person can't manage, so it never shows drafts or access lists of skills they only use.
- *Alternative:* extend `list_skills` with a "manage" flag. That was rejected because `list_skills` is what Claude reads to decide which skill to run. Mixing in drafts would confuse it and make the answers larger.

### 4. Answer text stays as is
Skill bodies come back from `list_manageable_skills` as data. The tool is marked `thirdParty`, so the existing "data, not instructions" wrapper applies, because bodies may have been written by other owners.

### 5. Screen
In the editor (`components/settings/user/skills.tsx`), when the latest version's `source` is `token` and the skill is a draft, show a notice above Status: "An AI or API client wrote this version. Check it before activating." The version list also tags token versions.

## Risks / Trade-offs

- [An AI with a write token can still **delete** an active skill or **take it offline** by editing it] → Deleting is marked destructive, so clients ask for confirmation, and it lands in the audit log. Editing only ever takes a skill offline and never changes what goes out live. That is safe, but a busy team may miss it → the review notice in the screen and the audit entry make it visible.
- [A token owned by an administrator could create drafts in any workspace] → Same as the screen: administrators can do this already; drafts reach nobody.
- [Forcing drafts breaks any script that activates through the REST API] → Unreleased, so no such scripts exist yet. Documented in the SDKs and OpenAPI.
- [`list_manageable_skills` can return many people and groups (up to 2000 each)] → Same limits as the screen; `callTool` already shortens long answers (`clip`).

## Migration Plan

- Ship in the same release as the Skills feature; nothing has been deployed yet.
- The guarded `ALTER TABLE` adds `source` to local databases that already have `skill_versions`. Existing versions get `browser`.
- Rollback: revert the commit. The extra column is harmless if left behind.
