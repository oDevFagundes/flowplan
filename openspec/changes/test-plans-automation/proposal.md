# Proposal

## Why

Test plans (change `add-test-plans`) only take results that people record by hand. Most teams also run automated tests in a pipeline, and those results end up in the CI log, away from the test cases and the requirements they check. Teams then either keep the same test in two places or can't see in Flowplan which requirements are covered by automated tests. The test scripts should stay in the team's repository (GitHub or Azure DevOps). What Flowplan needs is a way to match a script to a test case, to take a pipeline's results, and to start that pipeline.

## What Changes

- **Automated cases.** A test plan gets three new fields:
  - **ID**: the case number, e.g. `TC-12`, using the existing `id` field type with prefix `TC`.
  - **Automation**: Manual, Automated or Both.
  - **Automation ID**: optional, the test's full name in code.

  A test in the repository is linked to a case by putting the case ID in its name (`test("TC-12 rejects a complaint …")`), or by the Automation ID. Existing test plans can add these fields themselves. Nothing changes until they do.
- **Choosing cases by automation.** The Start run dialog gets a filter: all cases, manual only (Manual or Both), or automated only (Automated or Both). A tester's manual run can leave out what CI already covers.
- **Importing results from a pipeline.** A new endpoint, `POST /api/test-runs/import`, called with a Test results token (see below). It takes a JUnit XML report or a simple JSON list. The import:
  - matches each test to a case;
  - records Passed, Failed (with the error as actual output and the pipeline job as defect link) or Skipped;
  - either adds the results to an existing run or starts a new run marked as coming from CI;
  - answers with the counts and with the tests it could not match, which are not dropped silently.

  The existing report, Last result and the comparison with the previous run then work for automated tests too.
- **Retries and mixed runs.** A test that fails and then passes on a retry counts as Passed, and the report marks it **Flaky**. One run can hold both CI and manual results. CI results show "CI" and the pipeline name as the person who recorded them.
- **Pipeline connection.** A test plan can be connected to a **GitHub Actions** workflow or an **Azure Pipelines** pipeline, with an access token stored encrypted. Then:
  - the Start run dialog offers **Run automated tests**, which starts the pipeline with the run's ID, environment and suites, and the pipeline sends its results into that run;
  - the run shows "Waiting for pipeline" until the import arrives;
  - a case can show a link to its script in the repository.
- **API, SDKs and MCP.** The import and the connection commands are added to the OpenAPI document and the SDKs. The MCP tool `list_test_cases` returns a plan's cases with their automation fields, so an AI client can write test scripts from the manual steps. Writing scripts and opening pull requests stays outside Flowplan.
- **Guided setup for AI agents.**
  - A read-only MCP tool, `get_test_automation_guide`, returns setup instructions for one test plan. They are tailored to a chosen framework (Playwright first; also pytest, Jest, Cypress, .NET) and a CI (GitHub Actions or Azure Pipelines), and cover:
    - the reporter configuration that writes JUnit XML;
    - how to put the plan's case IDs in test names;
    - the exact import URL with the plan's ID;
    - the pipeline step;
    - where the token goes (a CI secret, never the repository);
    - the cases that are marked Automated but have no test yet.
  - A built-in MCP prompt, `setup_test_automation`, which appears as a slash command, walks an agent through the whole setup: read the guide, look at the repository (or create one), add the tests, run them locally, check the link, add the pipeline step, and set Automation ID on the cases.
- **Test results token.** A new API token kind, **Test results**, made for CI secrets.
  - It is bound to one test plan.
  - It can only send results to that plan (the import and its dry run), and every other route and the MCP server refuse it.
  - It has an expiry: 90 days by default, at most 365.
  - A leaked token can at worst add results to one plan.
  - Wider scoped and permission-based tokens are left for a later change. The existing read, write and clipper tokens are unchanged.
- **Import reachable outside the login wall.** The import route accepts only Bearer tokens and ignores session cookies and proxy identity headers, so it can be exposed on its own. The Coolify deployment (`docker-compose.yml`) gets a Traefik router for exactly `/api/test-runs/import` that skips `sso@file` and strips identity headers, as `/api/mcp` already does. Everything else stays behind the login wall. Imports are rate-limited per token.
- **Checking the link without recording.** The import accepts `dryRun=true`. It answers with which tests match which cases, and which tests and Automated cases are left over, without creating or changing a run. Agents and people can use it to check the setup from their own machine before the pipeline exists. The same check is offered as the MCP tool `check_test_link`, which takes the report's content, so an agent signed in to MCP (Keycloak or an API token) needs no extra token.

## Capabilities

### New Capabilities

- `test-automation`: the Test results token, marking cases as automated, matching tests in code to cases by ID, filtering runs by automation, importing pipeline results (JUnit/JSON) into runs (including retries, unmatched tests and mixed runs), checking the link with a dry run, and guiding AI agents through the setup with an MCP guide tool and prompt.
- `test-pipelines`: connecting a test plan to a GitHub Actions workflow or an Azure Pipelines pipeline, starting it from a run, linking the run to the pipeline job, and keeping its token safe.

### Modified Capabilities

(none. `test-plans` and `test-runs` are still only in the change `add-test-plans` and not yet in the main specs. This change adds to them through the two new capabilities above. `add-test-plans` should be archived before this one.)

## Out of scope

- Running test code inside Flowplan. Tests always run in the team's own pipeline.
- Writing tests or opening pull requests from Flowplan. An AI client can do that with the MCP tool and its own repository access.
- GitLab CI and Gitea/Forgejo Actions. The import works with them as it is; only starting their pipelines from Flowplan is left out for now.
- Azure DevOps boards sync (issues) through the existing issue sync.

## Impact

- `lib/database-setup.ts` (`testPlanSetup`): new fields `key` (id, prefix TC), `automation` and `automationId`.
- `lib/test-runs.ts`: automation filter on start; new `importResults`; Flaky and CI source on results.
- New `lib/test-import.ts`: JUnit XML and JSON parsing, size limits and matching.
- New `lib/test-pipelines.ts`: connection storage (sealed token), GitHub `workflow_dispatch` and Azure Pipelines "Runs – Run Pipeline" calls through `lib/safe-fetch.ts`, with allowed hosts.
- `lib/db.ts`, `lib/db-driver/postgres-schema.json`:
  - new columns on `test_runs` (`source`, `pipeline`);
  - new columns on `test_results` (`source`, `attempts`, `automation_ref`);
  - new table `test_pipelines`.

  This adds columns and a table only, with no `SCHEMA_VERSION` change unless the project rules require one for added columns.
- `app/api/[...path]/handler.ts` or a new route: `POST /api/test-runs/import` (accepts `application/xml` and `application/json`).
- `lib/api.ts`: `testpipeline.connect`, `testpipeline.disconnect`, `testrun.trigger`.
- `components/database-test-runs.tsx`:
  - automation filter and Run automated tests in the Start run dialog;
  - CI badge, Flaky marker and Waiting for pipeline state;
  - unmatched-tests list in the report.
- New settings panel for the pipeline connection, next to the database's Git connection settings.
- `lib/openapi.ts`, `sdk/*`, `lib/i18n-errors.ts`, locales.
- `lib/api-tokens.ts`, `lib/auth.ts`, `lib/types.ts`, `components/integration-settings.tsx`: the `testresults` token kind (scope plus bound page, refused everywhere except the import), and the creation form with a test plan picker.
- `docker-compose.yml` (Coolify deployment): the `flowplan-testimport` Traefik router.
- `lib/mcp.ts`:
  - tools `list_test_cases`, `get_test_automation_guide` and `check_test_link`;
  - prompt `setup_test_automation`.
- New `lib/test-automation-guide.ts`: the guide text per framework and CI, built from templates in the code (not from workspace content).
- Help page: "Automated tests", with GitHub Actions and Azure Pipelines examples.
- Tests: `tests/test-import.test.ts`, `tests/test-pipelines.test.ts`, additions to `tests/test-runs.test.ts`.
