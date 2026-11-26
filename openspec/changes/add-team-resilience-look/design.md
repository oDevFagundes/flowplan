# Design

## Context

The workspace look (#196) is a JSON value stored in `workspaces.theme`:

- Its shape is defined by `workspaceThemeSchema`: `accent`, `background`, and `fonts.{ui,display,mono}`.
- `themeCss()` in `lib/workspace-theme.ts` turns it into CSS variables for light and dark mode.
- Accents are refitted in OKLCH until text reaches 4.5:1 contrast.
- Backgrounds are curated presets only (`BACKGROUND_PRESETS`), not free colours.

Bundled typefaces are listed in `lib/theme-fonts.ts` and live in `public/fonts/theme/`. They follow some fixed rules:

- Every entry must provide one `latin` and one `latin-ext` WOFF2 for each face (`file: "<name>-{subset}-…"`).
- A test checks the catalogue against the files on disk and requires one `LICENSE-*.txt` per face, containing the SIL OFL text.
- The service worker already caches everything under `/fonts/` for offline use.

The source font files are in `~/.claude/skills/prd-template/brand/fonts/`:

- `ResilienceText-{Regular,Medium,SemiBold,Bold}.woff2`
- `ResilienceDisplay-{SemiBold,Bold}.woff2`

They are static (not variable) cuts, one file per weight, and are not split into language subsets.

Colours checked against the existing text tokens (`#1d1c22` / `#5e5a66` / `#6f6b78` in light, `#ecebf1` / `#b3afbd` / `#8e8a98` in dark):

- **Accent:** `#3626EF` on `#F7F1EC` is 6.99:1, and white on the accent is 7.83:1, so the light accent is used as picked. In dark mode the derivation gives `#859dff`.
- **Signal:** `#FF4D4D` on `#F7F1EC` is only 2.92:1. On Deep Indigo it is 5.79:1.
- **Sidebar:** muted text needs a sidebar no darker than about `#f3ece7`. `#f1e9e3` measured 4.32:1 and fails.

## Goals / Non-Goals

**Goals:**
- Build the brand look from the existing appearance building blocks so that published pages, forms, previews and marketplace sharing work without extra code.
- Keep every contrast guarantee the current tests enforce, including for the new preset.

**Non-Goals:**
- A general "named presets" catalogue or marketplace category. The Team Resilience preset is a single constant.
- Brand-specific type scale, weights or line heights. Flowplan's scale stays; only the families change.
- The `tr-icons` icon font, the pixel-grid header pattern, ranking colours and status colours.
- Making the brand look Flowplan's default.

## Decisions

### 1. Static, single-file faces in the font catalogue
Extend `Face` with an optional `subsets: false`, or a `file` without `{subset}`, that emits one `@font-face` with no `unicode-range` and lists one file in `bundledFontFiles()`. Add two catalogue entries:

- **`resilience-text`** ("ResilienceText", `sans`): faces 400, 500, 600 and 700, normal style.
- **`resilience-display`** ("ResilienceDisplay", `sans`): faces 600 and 700.

Rename the files to the catalogue's kebab-case convention, e.g. `resilience-text-400-normal.woff2`.

*Alternative:* split the fonts into latin and latin-ext subsets with a font tool. Rejected, because we have no rights to modify them and it adds no value for a single internal workspace.

*Note:* ResilienceDisplay has no 400 cut. Headings in Flowplan use weight 650, which the browser maps to 600 or 700. Text at 400 in the display slot (e.g. pages set to "Serif", which reuse `--font-display`) will use the 600 cut. That is acceptable, because it is the brand's only display weight.

### 2. Licence handling for proprietary faces
Add `licence: "ofl" | "proprietary"` to `BundledFont`, defaulting to `"ofl"`:

- **OFL faces:** the test keeps requiring the OFL text.
- **Proprietary faces:** the test requires a `LICENSE-<Name>.txt` notice saying the faces belong to Team Resilience and may only be used in Team Resilience workspaces.

`DESIGN.md` gets the same exception.

*Alternative:* skip the licence check for these files. Rejected, because the check is what stops untracked fonts from slipping into the repo.

### 3. `resilience` background preset

| Token | Light | Dark |
|---|---|---|
| `bg` | `#f7f1ec` | `#170632` |
| `surface` | `#fffaf6` | `#1f0c3f` |
| `sidebar` | `#f4ede8` (tune to ≥ 4.5:1 for muted) | `#11042a` |
| `hover` | `#ebe3dd` | `#2a1650` |
| `border` | `#ded8d5` (brand neutral‑2) | `#33205c` |

The values are final once the existing test "text colours keep their contrast on every background preset", and the inline-code contrast test, pass for them. The label is "Team Resilience" in both languages.

*Alternative:* allow free background colours. Rejected, because the codebase deliberately limits backgrounds to curated presets for contrast.

### 4. Optional `signal` in the look
- **Schema:** add `signal: hex.nullable().optional()` to `workspaceThemeSchema`. `normalizeTheme` keeps it when it is set.
- **`themeVariables`:**
  - Light mode: emit `--signal` as the picked colour if it reaches 4.5:1 on `bg`, `surface` and `sidebar`. Otherwise refit its lightness (the same `fitLightness` used for accents). For `#ff4d4d` on the brand background this gives a darker red of about `#d9302f`.
  - Dark mode: start from the picked colour and lighten if needed. `#ff4d4d` passes as is.
- **Settings UI:** no separate picker. The signal is set only by the brand preset and is cleared by "Reset to default". A picker can come later without changing the schema.

*Alternative:* use the accent machinery for signal (a full palette). Rejected, because signal is used as a single colour.

*Trade-off:* in light mode the greeting dot gets the darker, adjusted red rather than pure `#FF4D4D`. Emitting a separate decorative `--signal-mark` was considered but needs CSS changes across about 10 call sites. It is deferred (see Open Questions).

### 5. Brand preset as a constant plus a button
`lib/workspace-theme.ts` exports the preset:

```ts
BRAND_PRESETS = [{
  id: "team-resilience",
  name: "Team Resilience",
  theme: {
    accent: "#3626ef",
    background: "resilience",
    signal: "#ff4d4d",
    fonts: { ui: "resilience-text", display: "resilience-display" },
  },
}]
```

`workspace-look.tsx` renders a "Presets" row above the accent swatches. Clicking the preset replaces the draft with the preset's theme. Saving goes through the existing save, owner-permission and unsaved-bar flow. No new API.

*Alternative:* hard-code Team Resilience as the default in `globals.css`. Rejected by the user: the brand should be opt-in per workspace.

## Risks / Trade-offs

- **Proprietary fonts in a public repo would breach the licence.** → Confirm that `oDevFagundes/flowplan` is private before committing the files. Never open an upstream PR containing them. The whole change lands as one dedicated commit (tasks.md §0 and §6), so it can be reverted or dropped as a unit when syncing with `upstream`.
- **Upstream merges conflict in `lib/theme-fonts.ts`, `lib/workspace-theme.ts` and the settings component.** → Keep additions append-only (new array entries, new optional fields). Avoid reformatting existing code.
- **A marketplace-shared appearance that uses Resilience faces is broken on other instances.** → It falls back to the system sans (already how a missing face behaves). Optionally, block publishing looks that use proprietary faces; this is noted as an open question.
- **ResilienceDisplay has no italic and no 400 cut.** → The browser synthesises italic, and weights map to the nearest cut. Check the preview in both modes during implementation.
- **The adjusted signal red differs from the brand hex in light mode.** → This is intentional for accessibility (spec requirement) and documented in `DESIGN.md`.

## Migration Plan

- No database migration. Existing looks have no `signal` and still parse.
- Deploy as usual. A workspace owner applies the preset in Settings → Workspace → Appearance.
- Rollback: reset the workspace look to default, then revert the commits. A stored look whose `background` or font IDs no longer exist fails `parseTheme` and falls back to the default look.

## Open Questions

- Should publishing an appearance to the marketplace be blocked when it uses a proprietary face? This can be decided later; it doesn't change the preset.
- Should a later change add a decorative `--signal-mark` that always shows the exact `#FF4D4D`?
