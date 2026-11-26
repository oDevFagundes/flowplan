# Tasks

## 0. Commit isolation

The whole implementation lands in **one dedicated commit** that contains only this change. The working tree on `main` already has about 35 unrelated uncommitted changes, among them `locales/*.json` and `app/globals.css`, and those must stay out of it.

- [ ] 0.1 Before editing anything, record the pre-existing dirty files with `git status --short > "$SCRATCHPAD/pre-apply-status.txt"`. Verify the file lists the unrelated changes.
- [ ] 0.2 While implementing, never run `git add -A`, `git add .`, `git commit -a` or `git stash`. Verify at commit time (task 6.1) that nothing staged comes from the recorded list unless this change edited it.

## 1. Brand typefaces

- [ ] 1.1 Confirm the fork can hold proprietary fonts: `gh repo view oDevFagundes/flowplan --json visibility` returns `PRIVATE`, or Team Resilience has approved redistribution. Stop and ask the user if it is neither.
- [ ] 1.2 Copy the six Resilience WOFF2 files from `~/.claude/skills/prd-template/brand/fonts/` into `public/fonts/theme/`, renamed to the catalogue convention:
  - `resilience-text-{400,500,600,700}-normal.woff2`
  - `resilience-display-{600,700}-normal.woff2`

  Add `LICENSE-ResilienceText.txt` and `LICENSE-ResilienceDisplay.txt` notices saying the faces belong to Team Resilience and are for Team Resilience workspaces only. Verify with `ls public/fonts/theme | grep -i resilience` (8 files).
- [ ] 1.3 In `lib/theme-fonts.ts`:
  - Support single-file faces (no `{subset}`: one `@font-face` without `unicode-range`, one file in `bundledFontFiles()`).
  - Add `licence?: "ofl" | "proprietary"` to `BundledFont`.
  - Append the `resilience-text` (400–700) and `resilience-display` (600, 700) entries, both `sans` and `proprietary`.

  Verify with `npm run typecheck`.
- [ ] 1.4 Update `tests/workspace-theme.test.ts`:
  - The licence check accepts the Team Resilience notice for `proprietary` faces and still requires the OFL text for all others.
  - Add a test that `bundledFontFaces("resilience-text")` emits four rules with no `unicode-range`, all pointing to existing files.

  Verify that `npm test` passes.
- [ ] 1.5 Update the Schrift section of `DESIGN.md`: list the Resilience faces as proprietary, workspace-only exceptions to the OFL rule. Verify the section reads correctly.

## 2. Team Resilience background

- [ ] 2.1 Add the `resilience` preset to `BACKGROUND_PRESETS` in `lib/workspace-theme.ts` with the values from design.md. Tune the light `sidebar`/`hover` until muted text reaches ≥ 4.5:1. Verify that the existing tests "text colours keep their contrast on every background preset" and "inline code's accent keeps 4.5:1" pass with `npm test`.
- [ ] 2.2 Add the "Team Resilience" label for the `resilience` background in `components/settings/user/workspace-look.tsx` (`backgroundLabel`). Verify it shows in Settings → Workspace → Appearance with its light/dark swatch.

## 3. Signal colour

- [ ] 3.1 Add optional `signal` (`#rrggbb`, nullable) to `workspaceThemeSchema` and keep it in `normalizeTheme`. Extend the schema test: `signal` is accepted, invalid values are rejected, and looks without `signal` still parse. Verify with `npm test`.
- [ ] 3.2 Emit `--signal` from `themeVariables`. Fit its lightness (hue kept) until it reaches ≥ 4.5:1 on the mode's `bg`, `surface` and `sidebar`. Add a test: `#ff4d4d` on the `resilience` background gives a red that passes in light mode, and stays `#ff4d4d` in dark mode. Verify with `npm test`.
- [ ] 3.3 Make "Reset to default" clear `signal`, and make the look preview cards apply `--signal`. Verify manually that resetting removes the brand red.

## 4. Brand preset

- [ ] 4.1 Export `BRAND_PRESETS` with the `team-resilience` entry from design.md from `lib/workspace-theme.ts`. Add a test that the preset's theme passes `workspaceThemeSchema` and `normalizeTheme` unchanged. Verify with `npm test`.
- [ ] 4.2 Add a "Presets" row with a "Team Resilience" button (German and English via `t()`) to `components/settings/user/workspace-look.tsx`. It replaces the draft with the preset theme and is disabled for non-owners like the other controls. Verify in the running app (`npm run dev`) that clicking it updates both previews and shows the unsaved-changes bar, and that saving applies the look.
- [ ] 4.3 Run `npm run i18n` if new strings need locale entries, and verify `locales/*.json` stays consistent (the command exits 0).

## 5. Integration checks

- [ ] 5.1 With the preset saved, check in both light and dark mode:
  - interface text renders in ResilienceText and headings in ResilienceDisplay (DevTools → Computed → rendered font);
  - the page background is `#F7F1EC` / `#170632`;
  - primary buttons are `#3626EF` (light).
- [ ] 5.2 In a workspace without a look, check that no `resilience-*.woff2` request appears in the Network panel and that the colours match before the change. Verify that `npm test` and `npm run typecheck` pass.
- [ ] 5.3 Open a published page and a form from the branded workspace and verify that they use the brand fonts and colours, served from the Flowplan origin.
- [ ] 5.4 If the project's visual tests cover appearance settings, run `npm run test:visual`. Update snapshots only for the intended new preset row.

## 6. Dedicated commit

- [ ] 6.1 Stage only this change's paths, by explicit path:
  - `lib/theme-fonts.ts`
  - `lib/workspace-theme.ts`
  - `components/settings/user/workspace-look.tsx`
  - `tests/workspace-theme.test.ts`
  - `DESIGN.md`
  - `public/fonts/theme/resilience-*.woff2`
  - `public/fonts/theme/LICENSE-Resilience*.txt`
  - `openspec/changes/add-team-resilience-look/`
  - any other file this change created

  For files that already had unrelated edits (the `locales/*.json` files and `app/globals.css`, if touched), stage only this change's hunks: filter `git diff <file>` down to this change's hunks and run `git apply --cached`. Verify with `git diff --cached --stat` and `git diff --cached` that the staged set holds only this change, and with `git diff` that the unrelated edits are still unstaged.
- [ ] 6.2 Create one commit, for example "Workspace look: Team Resilience preset (brand colours and fonts)". End the message with the trailers required by `CLAUDE.md`:
  - `Co-Authored-By: Yannic Schuller <76843349+yannicschuller@users.noreply.github.com>`
  - `Co-Authored-By: Claude <noreply@anthropic.com>`

  Verify with `git show --stat HEAD` that it lists only this change's files, and with `git status --short` that the pre-existing unrelated changes remain uncommitted and unchanged.
- [ ] 6.3 Don't push. Report the commit hash to the user.

## Workflow follow-up

- Because everything lives in one commit, it can be reverted or dropped as a whole, for example when syncing with `upstream` or contributing upstream without the proprietary fonts.
- Archive the change with `openspec archive add-team-resilience-look` after review.
