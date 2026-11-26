# Tasks

## 1. Version source and the draft rule (`lib/skills.ts`, `lib/db.ts`)

- [x] 1.1 Add `source TEXT NOT NULL DEFAULT 'browser'` to `skill_versions` in the `CREATE TABLE` in `lib/db.ts`, plus a guarded `ALTER TABLE skill_versions ADD COLUMN source …` (the `PRAGMA table_info` pattern) for existing databases; regenerate with `node --import tsx scripts/db-pg-schema.mjs` and verify `node --import tsx scripts/db-pg-schema.mjs --check` and `tests/db-driver.test.ts` pass
- [x] 1.2 In `saveSkill`, when `user.apiScope` is set, save `status = "draft"` whatever was asked, and store `source = "token"` on the version (`browser` otherwise); `restoreSkillVersion` inherits it. Verify with new cases in `tests/skills.test.ts`: a token save with `status: "active"` is stored as draft; a token edit of an active skill makes it draft and it leaves `usableSkills`; a session save can still activate; `skill.restore` with a token gives a draft
- [x] 1.3 Add `, via API token` to the audit detail for token saves; verify in `tests/skills.test.ts` that the `skill.update` audit row's detail contains it
- [x] 1.4 Return `source` with each version from `skillSettings`; verify in `tests/skills.test.ts`

## 2. MCP tools (`lib/mcp.ts`)

- [x] 2.1 Add `save_skill` (write) calling `command(user, { action: "skill.save", … })`; map `skillId` to `id`; answer `{ id, version, status, slashName, note }`; the description says saves are drafts to be activated in Settings → Skills and explains the access entry formats. Verify in `tests/mcp-write-tools.test.ts`: an owner creates a skill (draft, version 1), changes it (version 2, previous version kept), an invalid name and a taken name are refused, and a member of only one of two workspaces is refused
- [x] 2.2 Add `delete_skill` (write, `destructive: true`) calling `command(user, { action: "skill.delete", id })`; verify in `tests/mcp-write-tools.test.ts` that an owner deletes (gone from `prompts/list`), a non-manager is refused, and `tools/list` shows `destructiveHint: true`
- [x] 2.3 Add `list_manageable_skills` (read, `thirdParty`) returning `skillSettings(user, workspaceId)` with only `manage: true` skills; verify in `tests/mcp.test.ts` that an owner sees drafts and the choices, and a plain member gets no skills, no choices and no other people's access lists
- [x] 2.4 Verify the module switch and token rules in `tests/mcp-write-tools.test.ts`: with Skills off the three tools are missing from `tools/list` and refused; with a read-only token `save_skill` and `delete_skill` return the read-only error; `toolModule("save_skill")`, `toolModule("delete_skill")` and `toolModule("list_manageable_skills")` return `skills` (`tests/feature-modules.test.ts`)
- [x] 2.5 Mention the three tools in the MCP server instructions text (the "Write tools create versions…" paragraph); verify `tests/mcp.test.ts` `initialize` expectations still pass

## 3. Screen (`components/settings/user/skills.tsx`)

- [x] 3.1 Show the notice "An AI or API client wrote this version. Check it before activating." above Status when the latest version's `source` is `token` and the skill is a draft; tag token versions in the version list. Add the strings to `locales/en.json`, `locales/reference/de.json`, `fr.json`, `ru.json` and `zh.json`. Verify with a case in `tests/browser/skills.spec.ts` (save through an API token, open the skill, see the notice, activate in the browser, then it appears in `prompts/list`), run on `desktop` and `mobile`

## 4. SDKs and API docs

- [x] 4.1 In `lib/openapi.ts`, `sdk/typescript/flowplan.ts` and `sdk/python/flowplan_client.py`, document that `skill.save` and `skill.restore` with an API token save drafts; verify the OpenAPI test (`tests/openapi*.test.ts`) and the SDK tests still pass

## 5. Integration check

- [x] 5.1 Run `npx tsc --noEmit` and the full unit suite; verify no new failures beyond the 4 that already fail without this change (docker-user ×2, helm-chart, space-git-export)
- [ ] 5.2 With the dev server and a write token, connect Claude Code (`claude mcp add --transport http …/api/mcp`), ask it to create a skill, check it appears as a draft in Settings → Skills with the notice, activate it, reconnect, and see `/mcp__flowplan__<name>`

## Workflow follow-up

- Archive the change (`openspec archive mcp-manage-skills`) once it's committed together with the Skills feature.
