# Proposal

## Why

Teams that plan their work in Flowplan write their functional tests somewhere else, usually a spreadsheet or a separate test tool. That loses the link between a test and the story it checks, and it leaves no record of which build passed which test. Flowplan already has what most of this needs: databases, relations, select fields and views. Only running the tests and keeping their results is missing.

## What Changes

- New database kind **Test plan** in the New page dialog (Database → Test plan), next to Tasks, Documents, Contacts and Flashcards. It creates a database whose records are test cases. The preset fields are Title, Suite, Priority, Pre-conditions, Steps, Expected output, Requirement (relation), Requirement link (url) and Last result. The views are "Test cases" (table grouped by suite) and "Runs".
- **Runs**: a person with edit access starts a run on a test plan. They give it a name, a build or version, an environment and the suites to include. The run keeps a copy of each included case as it was at the start. Each case then gets a result: Passed, Failed, Blocked or Skipped, with the actual output, a defect link (required for Failed), who recorded it and when. A run is completed by hand; cases without a result count as Not run.
- New view type **Runs** (`testrun`). It lists the plan's runs and opens one in two modes:
  - **Execute**: one case at a time, with keys P / F / B / S to record a result.
  - **Report**: pass rate, counts per result, failed and blocked cases with their defects, changes since the previous run, results per suite, and a plain-text summary to copy.
- **Last result** stays a normal select field. Flowplan writes it each time a result is recorded, so tables, boards, filters, dashboards, CSV export and the API show it without changes.
- Commands on `POST /api/command`: `testrun.start`, `testrun.record`, `testrun.complete`, `testrun.reopen`, `testrun.update`, `testrun.delete`, and the reads `testrun.list` and `testrun.report`. Read-only MCP tools `list_test_runs` and `test_run_report` return a plan's runs and a run's report.
- New feature module **Test plans**, which owners can switch off like Flashcards.

## Capabilities

### New Capabilities

- `test-plans`: a test plan database, its test cases and suites, and the link from each case to the story or requirement it tests.
- `test-runs`: running a test plan: starting and completing runs, recording a result per case, the copy kept of each case, the Last result field, and the run report.

### Modified Capabilities

(none. `workspace-appearance` and `skills/mcp-skill-management` are unrelated.)

## Impact

- `lib/database-kinds.ts`, `lib/database-setup.ts` (`testPlanSetup`), `components/database-kind-picker.tsx`, `components/new-page-dialog.tsx`: the new kind.
- `lib/types.ts`, `lib/database-schema.ts`: view type `testrun`.
- `lib/db.ts`, `lib/db-driver/postgres-schema.json`: new tables `test_runs` and `test_results`. This adds tables only, so `SCHEMA_VERSION` stays the same, as it did for Flashcards.
- New `lib/test-runs.ts` (commands, report), wired in `lib/api.ts` next to `sprint.*`.
- New `components/database-test-runs.tsx`, loaded from `components/database-view.tsx` like `DatabaseSprints` and `DatabaseStudy`.
- `lib/feature-modules.ts`: module `testplans`, with the view and kind mapped to it.
- `lib/mcp.ts`, `lib/openapi.ts`, `sdk/typescript/flowplan.ts`, `sdk/python/flowplan_client.py`: the new commands and the MCP tool.
- Archive and page copy (`lib/archive.ts`, `lib/page-transfer.ts`): runs and results go with the page.
- Locales (en, de, fr, ru, zh): new strings.
- Tests: `tests/test-runs.test.ts`, `tests/browser/test-runs.spec.ts`.
