# Proposal

## Why

Team Resilience uses Flowplan internally and wants its workspaces to look like Team Resilience: its brand colours and the ResilienceDisplay / ResilienceText typefaces. The source is the Office Mobile style guide, using only its brand colours and fonts and nothing mobile-specific. Flowplan already has a per-workspace appearance (accent, background tint, three typefaces), but none of its choices can produce the Team Resilience look. The brand fonts aren't available, the warm `#F7F1EC` page background and Deep Indigo dark surfaces aren't a preset, and the secondary brand red can't be set.

## What Changes

- Add the Team Resilience typefaces to the bundled font catalogue, so they can be picked in the Interface and Heading slots:
  - **ResilienceText**: 400, 500, 600, 700.
  - **ResilienceDisplay**: 600, 700.
  - The font files are committed to the repo under `public/fonts/theme/`.
- Add a **"Team Resilience" background preset**:
  - Light mode: warm off-white `#F7F1EC` page and white surfaces.
  - Dark mode: Deep Indigo `#170632` page and indigo surfaces.
- Add an optional **signal colour** to the stored workspace look. The preset sets it to brand red `#FF4D4D`, adjusted only where it is used as text and would fall below 4.5:1.
- Add a one-click **"Team Resilience" brand preset** in Settings → Workspace → Appearance. It fills the draft with:
  - accent `#3626EF`
  - background `resilience`
  - signal `#FF4D4D`
  - Interface font ResilienceText
  - Heading font ResilienceDisplay
  - Code font unchanged (JetBrains Mono)

  The owner can still adjust the draft before saving.
- Document the preset in `DESIGN.md`. Record that the Resilience faces are proprietary, unlike every other bundled face (SIL OFL).

Not changing:
- Flowplan's default look.
- Logo and favicon (they already follow the accent).
- Icons.
- The type scale.
- Status colours.
- Anything mobile-specific from the style guide.

## Capabilities

### New Capabilities
- `workspace-appearance`: the look a workspace's owners choose for all members (accent, background tint, signal colour, typefaces, named brand presets), how it is validated, and the contrast guarantees it keeps.

### Modified Capabilities
<!-- None: openspec/specs/ is empty. -->

## Impact

- **Code:**
  - `lib/theme-fonts.ts`: catalogue entries, plus support for faces delivered as a single file instead of latin/latin-ext subsets.
  - `lib/workspace-theme.ts`: background preset, `signal` in the schema and variables, the brand preset constant.
  - `components/settings/user/workspace-look.tsx`: preset button and background label.
- **Assets:** six WOFF2 files plus a licence/notice file in `public/fonts/theme/`. The repo now carries proprietary font files. The fork `oDevFagundes/flowplan` must stay private, or Team Resilience must allow redistribution.
- **Tests:** `tests/workspace-theme.test.ts` (catalogue ↔ files, contrast on the new background, schema accepts `signal`).
- **Marketplace:** a published appearance that uses the Resilience faces renders correctly only on instances that ship those files. Elsewhere it falls back to the system sans.
- **No database migration:** the look is stored as JSON in `workspaces.theme`. Unknown fields fail to parse today, so `signal` must be added to the schema before any look stores it.
