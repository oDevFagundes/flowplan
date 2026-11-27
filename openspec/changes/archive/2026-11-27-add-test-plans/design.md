# Design

## Context

See proposal.md for the motivation and specs/ for the behaviour. Two existing features already do most of what this change needs:

- **Sprints** (`lib/sprints.ts`, `components/database-sprints.tsx`): a lifecycle on top of a database (`planned → active → closed`) driven by `sprint.*` commands in `lib/api.ts`. Totals are saved when a sprint closes (`completed`, `committed`), and a view type `sprint` draws the charts.
- **Flashcards** (`docs/specs/flashcards.md`, `lib/study*.ts`, `components/database-study.tsx`): a database kind with preset fields and views (`flashcardsSetup` in `lib/database-setup.ts`), a view type `study` with a keyboard focus mode, and state kept in new tables (`card_states`, `review_log`). New tables only, so `SCHEMA_VERSION` (now 123) did not change. The feature module `flashcards` in `lib/feature-modules.ts` hides it.

Relations are one-way (`relationPage`; rollups follow only a relation of their own database). Database settings are one JSON column written whole by `storeSettings`, with no version check.

## Goals / Non-Goals

**Goals:**
- Test cases are plain records, so every database feature works on them without changes.
- A run's history never changes because someone edited a test case.
- Only the parts that a database can't do are new: runs, results, and the Runs view.

**Non-Goals:**
- Expected output per step. Steps stay one text field, with one expected output per case.
- Nested suites, test sets shared across plans, or one run spanning several plans.
- Automated test import (JUnit and similar), a Jira sync of results, or creating defects in Jira.
- A coverage screen in the stories database. Coverage is a view of the plan grouped by Requirement (spec `test-plans`).
- Charts of results over time across runs. A follow-up could add a dashboard tile.

## Decisions

### 1. A database kind, not a page kind
`testplan` joins `databaseKinds` with a `testPlanSetup(tr)` like `flashcardsSetup`. A new page kind would need changes in about 140 places that branch on `page.kind` (archive, search, export, offline, mobile intents).
*Alternative:* a template in the template catalog. Rejected because a template can't add the Runs view's behaviour or the result tables.

### 2. Runs and results in two new tables, not in database settings
```
test_runs(id, workspace_id, page_id → pages CASCADE, name, build, env,
          tester_id, state 'active'|'completed', suites JSON,
          totals JSON NULL, started_at, completed_at NULL,
          created_by, version)
test_results(run_id → test_runs CASCADE, row_id, page_id → pages CASCADE,
          position, snapshot JSON, status NULL|'passed'|'failed'|'blocked'|'skipped',
          actual, defect, recorded_by NULL, recorded_at NULL, version,
          PRIMARY KEY(run_id,row_id))
index test_runs(page_id, started_at); index test_results(page_id, row_id)
```
`row_id` has no foreign key, so results outlive a deleted record (spec: deleted cases still show). Both tables are added in `lib/db.ts` (a `migrateTestRuns`, like `migrateFlashcards`) and in `lib/db-driver/postgres-schema.json`. Because only tables are added, `SCHEMA_VERSION` stays the same.
*Alternative:* the run list in `settings.testRuns`, like `sprints`. Rejected because settings are rewritten whole without a version check, so two people starting runs at the same moment could lose one. Unknown settings keys are also stripped by `settingsSchema.parse` on a server that doesn't know them. Sprints get away with it because they change rarely and by one person.
*Alternative:* runs and results as two more databases linked by relations. Rejected because starting a run would have to create a record per case, the report would need totals across relations that rollups don't provide, and the copy of each case would have to live in hidden fields.

### 3. The copy of each case is taken at start
`testrun.start` reads the plan's fields and the visible rows of the chosen suites (`hiddenRowIds` from `lib/row-access.ts`) and writes one `test_results` row per case. Each row's `snapshot` holds `{ fields: [{id,name,type}], cells, title }`, plus the relation's display titles resolved at start, so the run renders without the live record or the stories database. If the `suite` field is gone, every case is under "No suite". Rows are ordered by suite option order, then by the plan's default view order.

### 4. Last result is an ordinary select field written by the server
`testPlanSetup` creates the fields with the fixed ids `suite` and `lastResult` (like `flashcardsSetup` uses `back` and `type`), so the run code finds them without a settings key; settings are the one place an older server could strip an unknown key. Last result has the options Passed, Failed, Blocked, Skipped and Not run. After `testrun.record`, `testrun.delete` or `testrun.reopen`, the server takes, for each touched row, the status from the latest run (by `started_at`) that has a result for it, or "Not run", and writes the cell straight into the row, as `sprint.complete` writes its Sprint property: the row's version goes up and open views reload it, but no automation or record history entry fires for it (a run recording 200 results should not start 200 automations). If the field is missing or no longer a select, the write is skipped.
*Alternative:* a new computed field type. Rejected because every computed type needs handling in many places (`row-transfer.ts`, `record-to-page.ts`, `database-csv.ts`, `markdown-records.ts` and others, as `sprint` and `rollup` show), while a select works everywhere already. The trade-off is that a person can type over it. The next recorded result corrects it, and the field description says so.

### 5. Commands in `lib/test-runs.ts`, routed like `sprint.*`
`testrun.start | record | complete | reopen | update | delete` need edit access (`write()` in `lib/api.ts`: `requirePage(user, page, true)` and `requireUnlocked`). Reading goes through GET routes, not commands, because `POST /api/command` refuses read-only API tokens: `GET /api/test-runs?page=` (the list) and `GET /api/test-run?page=&run=` (one run with its cases and report), wired like `/api/sprint-charts`. `record` checks the run's `version` for the result row and returns the new one. It refuses a run that isn't `active`, and a Failed result without a defect URL (`z.string().url()`). Each command creates a version and a live update event for the page, so open Runs views refresh as sprints do. Each also writes an audit entry: start, complete, reopen and delete, but not each recorded result.

### 6. Report computed on read, totals frozen on complete
`testrun.report` computes counts, pass rate, failed and blocked cases, per-suite counts, and the comparison with the previous run of the same page by `started_at`, all from `test_results`. `complete` stores the same counts in `test_runs.totals` so the runs list draws bars without reading every result, which is how sprints keep velocity. The copyable summary is built on the client from the report.

### 7. The Runs view (`testrun`)
`components/database-test-runs.tsx` is loaded with `dynamic()` in `components/database-view.tsx` next to `DatabaseSprints` and `DatabaseStudy`, and hides the toolbar parts that don't apply, as the study view does. It has three states: the runs list, Execute and Report. The run and mode go in the page location (`lib/page-location.ts`: `&view=<id>&run=<id>`, plus `&report=1` for the report; a run needs its view and never goes with `study`). Unlike a study link, the address keeps the run while it is open (`history.replaceState`, no new history entry), so a reload or a shared link opens it again; going back to the list removes it. Result colours are derived from the shared `--block-*` palette in `app/globals.css`, which already has its dark values; text in a result colour is mixed towards `--text` so it stays readable. The keys P/F/B/S are handled inside the view, as the study view handles 1–4 (not in the app-wide `lib/keymap.ts`), and ignored inside inputs, dialogs and with a modifier. The layout follows the prototype: case list on the left, the case on the right, and stacked on phones.

### 8. Feature module and old clients
A new module `testplans` in `lib/feature-modules.ts` with `VIEW_MODULE.testrun = "testplans"` and the kind hidden in `database-kind-picker.tsx` when the module is off, exactly as flashcards. `testrun` is added to the view type enum in `lib/database-schema.ts` and `lib/types.ts`. Older clients don't send runs or results back, because those are never part of `database.update`, so they can't remove them.

### 9. API, MCP and SDKs
The commands and the two GET routes go into `lib/openapi.ts` and both SDKs. MCP gets the read-only tools `list_test_runs` and `test_run_report`, which call `testRunList` and `testRunDetail` directly (as `study_decks` calls `studyDecks`) and are tagged to the `testplans` module through `toolModule`. Write tools for runs are left out of v1, so an AI can't mark tests as passed without a person.

### 10. Runs with the page (duplicate, archive, trash, templates)
`lib/test-runs-archive.ts` holds one export shape used by both paths:
- **page.duplicate** (`duplicatePageTree`, with `{ testRuns: true }` passed to `duplicatePages`) copies every run under a new id, with the results moved onto the copied records;
- **the workspace archive** carries the runs as `testRuns` in the database's extras (`lib/archive-extras.ts`), validated with zod on import, and sets people who aren't members to none.

Starter content and saved templates never pass the option and never read the archive extras, so a page made from a template starts without runs. Trash is a soft delete (`deleted_at`), so runs stay through trash and restore.

Two rules keep copies safe:
- results of records the copier can't read are left out, because their saved copy would show the record;
- a case deleted before the copy keeps its saved copy under a fresh record id, so a result never points at a record of another page.

### 11. No Requirement relation without a target
Flowplan refuses a relation field without a target (`validateDatabaseRelations`), so a plan with a target-less Requirement field could not save its fields any more, which would break New suite as well. `testPlanSetup` therefore leaves the relation out when no requirements database is chosen. `setRequirementPage` adds it, before Requirement link, when one is chosen. The spec was changed to match.

## Risks / Trade-offs

- [Large plans make big copies at start] → A copy is one JSON per case, a few KB each. Start is capped at 2,000 cases per run and refused above that with a clear message.
- [Last result can be typed over by hand] → It is corrected by the next recorded result, and the field description says it is set by runs.
- [A case hidden from the starter by row access is left out of the run] → Intended. The start dialog shows how many cases will be included.
- [Relation titles in the copy go stale if a story is renamed] → The copy shows the title at start, which is what was tested. The live link still opens the current story.
- [Archive and copy paths miss the new tables] → `lib/archive.ts` and `lib/page-transfer.ts` get explicit handling, with tests (spec: runs move with the page).

## Migration Plan

New tables only. They are created on start for SQLite and through `postgres-schema.json` for Postgres. Existing databases are untouched. Rolling back to an older version leaves the tables in place and unused, and test plans then show their table views, without the Runs view.
