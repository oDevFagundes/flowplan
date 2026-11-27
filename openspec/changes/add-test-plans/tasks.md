# Tasks

## 1. Test plan database kind

- [x] 1.1 Add `testplan` to `databaseKinds` (`lib/database-kinds.ts`) and write `testPlanSetup(tr)` in `lib/database-setup.ts`: fields `title`, `suite` (select, starting options "Suite 1"), `priority` (High/Medium/Low), `pre`, `steps`, `expected`, `requirement` (relation to the chosen requirements database; left out when none is chosen, since a relation needs a target), `link` (url), `lastResult` (select: Passed/Failed/Blocked/Skipped/Not run, description "Set by test runs"); views "Test cases" (table grouped by `suite`, default) and "Runs" (`testrun`). Verify: a new `tests/test-runs.test.ts` creates a page with `databaseKind: "testplan"` and asserts the field ids, types and both views.
- [x] 1.2 Add `testrun` to the view type enum in `lib/database-schema.ts` and `lib/types.ts`, and module `testplans` in `lib/feature-modules.ts` (`VIEW_MODULE.testrun`, kind mapping), following `flashcards`. Verify: `npm run typecheck`; a test that `database.update` accepts a view of type `testrun` and that a workspace with the module off gets no `testplan` choice.
- [x] 1.3 Offer "Test plan" in `components/database-kind-picker.tsx` (with the description line from the prototype) and pass an optional stories database for the Requirement relation from `components/new-page-dialog.tsx` through `page.create` in `lib/api.ts`. Verify: in `npm run dev`, Database → Test plan → Create page opens a table grouped by Suite with all fields; choosing "User stories" sets the relation's target.
- [x] 1.5 Add a "New suite" button to the table, list and board views of a test plan (`components/database-view.tsx`): a dialog that adds the name as a Suite option, refuses an existing name, and turns off "hide empty groups" in the views grouped by Suite so the new group shows at once. Verify: in the running app, New suite → "Closing and reporting" shows an empty group in Test cases; the same name again is refused.
- [x] 1.4 Add the new strings to all locales (en, de, fr, ru, zh) with `npm run i18n`. Verify: the i18n script reports no missing keys.

## 2. Storage

- [x] 2.1 Add `test_runs` and `test_results` (design §2) in `lib/db.ts` as `migrateTestRuns`, called next to `migrateFlashcards`, without changing `SCHEMA_VERSION`. Verify: a test opens a fresh data dir and finds both tables and their indexes; deleting the page removes its runs and results (foreign key cascade).
- [x] 2.2 Add both tables and indexes to `lib/db-driver/postgres-schema.json` in the same shape. Verify: `npm run check:standalone` (fresh Postgres schema) and `npm run test:db` pass.

## 3. Run commands and the Last result field

- [x] 3.1 Create `lib/test-runs.ts` with `testrun.start`: edit access, name/build/env/tester/suites checked with zod, visible rows only (`hiddenRowIds`), refused with 0 or more than 2,000 cases, one `test_results` row per case with its copy (design §3). Route `testrun.*` in `lib/api.ts` next to `sprint.*`. Verify in `tests/test-runs.test.ts`: a start with two suites creates the right cases in order; empty and oversized starts return 400; a reader gets 403; a row hidden from the starter is left out.
- [x] 3.2 Add `testrun.record` (status, actual up to 10,000 chars, defect URL required for Failed, row version check, refused on a completed run) and the Last result update (design §4). Verify: tests for pass/fail/blocked/skip, Failed without a defect → 400, a stale version → 409, two people recording different cases both succeed, Last result follows the latest run and ignores an older run's edit, and a deleted or retyped `lastResult` field doesn't break recording.
- [x] 3.3 Add `testrun.complete` (saves totals and completion time), `testrun.reopen`, `testrun.update` (name, build, env) and `testrun.delete` (removes results, recomputes Last result), each with an audit entry and a live update event. Verify: tests that complete freezes results and stores totals, reopen allows recording again, and delete sets Last result back to Not run when no run remains.
- [x] 3.4 Add the reads `GET /api/test-runs` and `GET /api/test-run` (design §5, §6): counts, pass rate (Passed ÷ (Passed + Failed + Blocked), "–" when 0), failed then blocked cases, per-suite counts, and fixed and new failures against the previous run. Verify: tests with the prototype's sample runs give 75% for 6/1/1/1, list TC-006 as a new failure, and leave out the comparison for the first run; a case deleted after the run still appears in its report.
- [x] 3.5 Check that editing or deleting a test case leaves running and completed runs unchanged. Verify: a test edits Expected output during a run and asserts the run's copy keeps the old text while a new run gets the new one.

## 4. Runs view

- [x] 4.1 Create `components/database-test-runs.tsx`, loaded with `dynamic()` in `components/database-view.tsx`: the runs list (newest first, result bar from totals or live counts, state), and the Start run dialog (name, build, environment, tester, suites with case counts). Read-only people see no start or record controls. Verify: `tests/browser/test-runs.spec.ts` starts a run and sees it listed as In progress.
- [x] 4.2 Execute mode: case list by suite with result dots, the current case's copy (pre-conditions, numbered steps, expected output, requirement, link), actual output and defect link, result buttons, P/F/B/S handled in the view like the study view's 1–4 (ignored in inputs), moving on to the next case without a result. Verify: the browser spec records a run with the keyboard, is stopped on Failed without a defect, and works at 390 px width.
- [x] 4.3 Report mode and the Execute/Report switch: summary, counts, failed and blocked list with Open, comparison, per-suite table, Copy summary (with the select-text fallback). Completing a run opens its report, and a completed run in the list opens the report. Verify: the browser spec completes a run and checks the pass rate, the failed case and the copied text.
- [x] 4.4 Put the open run and mode in the page location (`lib/page-location.ts`, `run` parameter) so a link opens it. Verify: a test in `tests/page-location.test.ts` (or the existing location test) round-trips the parameter; reloading the page in the browser spec keeps the run open.
- [x] 4.5 Check both themes and the module switch: the view uses only tokens from `app/globals.css`, and with `testplans` off the Runs view shows the module-off notice like the study view. Verify: `npm run test:visual` for the new view in light and dark, and the browser spec with the module off. *Done as: the colours come from the shared `--block-*` palette; `tests/browser/test-runs.spec.ts` writes Execute and Report screenshots in light and dark (desktop and 390 px) to `test-results/`, which were reviewed. No `test:visual` baseline was added, because its baselines belong to the CI environment (playwright.visual.config.ts) and the study and sprint views have none either.*

## 5. Page lifecycle

- [x] 5.1 Keep runs and results with the page in duplicate, archive export and import, trash and restore (`lib/page-transfer.ts`, `lib/archive.ts`), and start without runs when a page is made from a template. Verify: tests for duplicate (new run ids, same results), archive round-trip, trash/restore, and template copy (no runs).

## 6. API, MCP and SDKs

- [x] 6.1 Document the `testrun.*` commands in `lib/openapi.ts` and regenerate the SDKs (`npm run sdk`). Verify: the OpenAPI tests pass and the SDK diff contains only the new commands.
- [x] 6.2 Add the read-only MCP tools `list_test_runs` and `test_run_report` to `lib/mcp.ts`, mapped to the `testplans` module in `lib/instance-modules.ts`. Verify: a test in `tests/test-runs.test.ts` (or `tests/mcp-*.test.ts`) calls both with a read token and gets the report; with the module off the tools are not listed.

## 7. Documentation and final checks

- [ ] 7.1 Write the help page for test plans and runs (`npm run help-docs`) and a CHANGELOG entry. Verify: the help page builds and links from the Database help. *Open: the docs source repo (flowplan-docs) is not in this checkout. The page is written in `help/test-plans.{en,de}.md`, its sections are merged into `lib/ai/help-docs.json` with the help-docs script, and the release note is `release-notes/0.12.0.json`. Still to do in flowplan-docs: add the page and link it from the Database page.*
- [ ] 7.2 Run `npm run typecheck`, `npm test`, `npm run test:db`, `npm run quality` and the new browser spec. Verify: all pass; note any test that was already failing before this change.
