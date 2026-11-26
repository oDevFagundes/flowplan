# workspace-appearance Specification

## Purpose

Lets a workspace's owners give every member a consistent look: accent colour, background tint, signal colour and typefaces. This includes named brand presets such as Team Resilience. Text in that look stays readable (WCAG AA) in light and dark mode.

## Requirements

### Requirement: Team Resilience typefaces are selectable
The appearance settings SHALL offer ResilienceText and ResilienceDisplay as bundled typefaces, served from the Flowplan server itself. ResilienceText SHALL provide weights 400, 500, 600 and 700. ResilienceDisplay SHALL provide weights 600 and 700. A browser SHALL download a Resilience face only when a workspace look uses it.

#### Scenario: Picking the brand faces
- **WHEN** an owner opens Settings → Workspace → Appearance → Typefaces
- **THEN** ResilienceText and ResilienceDisplay appear among the bundled sans-serif choices for the interface and heading slots

#### Scenario: Default look loads no brand font
- **WHEN** a workspace uses Flowplan's default look
- **THEN** no Resilience font file is requested

#### Scenario: Font files are served locally
- **WHEN** a look that uses ResilienceText is rendered in the app, a published page or a form
- **THEN** the font is fetched from the Flowplan origin and no external font service is contacted

#### Scenario: Missing font files fall back gracefully
- **WHEN** a look refers to a Resilience face whose file cannot be loaded
- **THEN** text renders in the platform's sans-serif fallback and the page stays usable

### Requirement: Team Resilience background preset
The background choices SHALL include a "Team Resilience" preset. In light mode its page background SHALL be `#F7F1EC` and its surfaces white or near-white warm tints. In dark mode its surfaces SHALL be Deep Indigo `#170632` and indigo tints of it.

#### Scenario: Light mode surfaces
- **WHEN** a workspace with the Team Resilience background is viewed in light mode
- **THEN** the page background is `#F7F1EC`

#### Scenario: Dark mode surfaces
- **WHEN** the same workspace is viewed in dark mode
- **THEN** the page background is `#170632`

#### Scenario: Text keeps its contrast
- **WHEN** primary, secondary or muted text is drawn on the preset's page, surface or sidebar colour, in light or dark mode
- **THEN** its contrast ratio is at least 4.5:1

### Requirement: Workspace signal colour
A workspace look SHALL accept an optional signal colour (`#rrggbb`) that replaces Flowplan's signal colour for that workspace. Where the signal colour is used as text and does not reach 4.5:1 on the page backgrounds, the system SHALL adjust its lightness (keeping the hue) until it does, in each mode.

#### Scenario: Signal colour applied
- **WHEN** a look stores signal `#ff4d4d`
- **THEN** brand moments that use the signal colour (for example the greeting dot) show `#ff4d4d`

#### Scenario: Readable as text
- **WHEN** the signal colour is used for text, such as a destructive menu item, in light mode on `#F7F1EC`
- **THEN** that text reaches at least 4.5:1, using a darker red of the same hue when needed

#### Scenario: Invalid signal rejected
- **WHEN** a look is saved with a signal value that is not a `#rrggbb` colour
- **THEN** the save is rejected with a validation error and the stored look is unchanged

#### Scenario: Looks without signal unchanged
- **WHEN** a previously saved look without a signal colour is loaded
- **THEN** it parses successfully and Flowplan's own signal colour is used

### Requirement: Team Resilience brand preset
The appearance settings SHALL offer a "Team Resilience" preset. Applying it SHALL set the draft look to accent `#3626EF`, the Team Resilience background, signal `#FF4D4D`, ResilienceText for the interface and ResilienceDisplay for headings, and SHALL leave the code font at its default. Applying the preset SHALL NOT save until the owner saves.

#### Scenario: Applying the preset
- **WHEN** an owner clicks "Team Resilience" in the appearance settings
- **THEN** the light and dark previews show the brand accent, background and typefaces, and the unsaved-changes bar appears

#### Scenario: Saving the preset
- **WHEN** the owner saves after applying the preset
- **THEN** every member of the workspace sees the Team Resilience look, unless they chose Flowplan's own look for themselves

#### Scenario: Adjusting after applying
- **WHEN** the owner applies the preset and then changes the accent before saving
- **THEN** the saved look has the changed accent and the other preset values

#### Scenario: Non-owners cannot apply
- **WHEN** a member who is not an owner opens the appearance settings
- **THEN** the preset control is not available to them, as with the other appearance controls

### Requirement: Default look is unaffected
Adding the brand typefaces, background, signal colour and preset SHALL NOT change the look of workspaces that do not choose them.

#### Scenario: Existing workspace
- **WHEN** a workspace that never set a look is opened after this change
- **THEN** its colours and typefaces are identical to before the change
