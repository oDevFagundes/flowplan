# Spec Delta

## Purpose

Connects automated tests that live in a team's repository to the test cases of a Flowplan test plan, so pipeline results are recorded in the same runs, reports and Last result as manual testing.

## ADDED Requirements

### Requirement: Test results token
A person with edit access to a test plan SHALL be able to create an API token of the kind Test results, bound to that plan, with an expiry of at most 365 days (90 by default). It SHALL be shown once, and SHALL be listed and revoked like other tokens with its plan's name. It SHALL be accepted only by the import and its dry run for that plan. Every other API route, the MCP server and imports into other plans SHALL refuse it.

#### Scenario: Create for CI
- **WHEN** a person creates a Test results token for "Complaint handling" with the default expiry
- **THEN** the token is shown once, and the token list shows it as "Test results · Complaint handling", expiring in 90 days

#### Scenario: Used elsewhere
- **WHEN** a client calls `POST /api/command`, a GET route or `/api/mcp` with that token
- **THEN** the request is refused with 401 and nothing is read or changed

#### Scenario: Another plan
- **WHEN** a client sends an import for another test plan with that token
- **THEN** the import is refused with 403

#### Scenario: Creator loses access
- **WHEN** the token's creator no longer has edit access to the plan, or the plan is in the trash
- **THEN** imports with the token are refused with 403

### Requirement: Import authenticates by token alone
The import route SHALL authenticate only by its Bearer token. It SHALL ignore session cookies and identity headers from a sign-in proxy, so it can be exposed outside a login wall on its own. It SHALL allow at most 30 imports per minute per token, answering 429 beyond that.

#### Scenario: Forged proxy header
- **WHEN** a request to the import carries `X-Auth-Request-User` of an existing person and no token
- **THEN** it is refused with 401

#### Scenario: Too many imports
- **WHEN** a token sends a 31st import within one minute
- **THEN** it is refused with 429 and a Retry-After header

### Requirement: Automation fields on test cases
A new test plan SHALL have an ID field (prefix TC, numbered per record), an Automation field (Manual, Automated or Both; empty counts as Manual) and an Automation ID text field. An existing test plan SHALL keep working without these fields, and SHALL gain the matching and filtering below once a person adds an ID or Automation ID field to it.

#### Scenario: New test plan
- **WHEN** a person creates a test plan
- **THEN** its test cases show ID (TC-1, TC-2, …), Automation and Automation ID next to the existing fields

#### Scenario: Existing test plan
- **WHEN** a test plan created before this change has no ID field
- **THEN** its runs, report and manual recording work as before, and an import matches cases only by Automation ID

### Requirement: Match a test to a case
An imported test SHALL be matched to a case of the plan in this order: a case whose Automation ID equals the test's full name (class or file and name, trimmed); else the first case ID of this plan's prefix found in the test's name or tags (e.g. `TC-12`). A case ID SHALL match only a case that is not deleted. Several tests matching one case SHALL be combined into one result for that case.

#### Scenario: Case ID in the test name
- **WHEN** a JUnit report contains `test "TC-12 rejects a complaint without a batch number"`
- **THEN** its result is recorded on case TC-12

#### Scenario: Automation ID
- **WHEN** case TC-30 has Automation ID `complaints.spec.ts › closes a complaint` and the report contains that test
- **THEN** its result is recorded on TC-30 even though the name has no case ID

#### Scenario: Two tests for one case
- **WHEN** two tests both name TC-12 and one passes while the other fails
- **THEN** TC-12 is recorded as Failed, and its actual output lists the failing test

### Requirement: Import results into a run
A client with a Test results token bound to a test plan SHALL be able to send a JUnit XML report or a JSON list of results to that plan, as long as the token's creator still has edit access to it. Without a run ID, the import SHALL start a new run with the given name, build and environment, holding only the matched cases. With the ID of a run in progress, it SHALL add to that run. A completed run SHALL refuse imports.

#### Scenario: New CI run
- **WHEN** a pipeline sends a JUnit report with 40 tests, 38 of them matched, with name "Nightly", build "1.6.0+512" and environment TST
- **THEN** a run "Nightly" is created marked CI, holding the 38 matched cases with their results, and the answer lists the 2 unmatched tests

#### Scenario: Into an existing run
- **WHEN** a pipeline sends results with the ID of a run that a tester already started
- **THEN** the matched cases of that run get their results, cases not in the run are reported as not in the run, and the run stays In progress

#### Scenario: Other token kinds
- **WHEN** a client sends an import with a read, write or clipper token, or with only a browser session
- **THEN** the import is refused with 401 or 403 and nothing changes

### Requirement: Complete a run after an import
After recording, an import SHALL complete the run, as completing it on the screen does, when the import started the run or the run was started for the pipeline (Run automated tests). A run a person started SHALL stay In progress. A client SHALL be able to override this with `complete=true` or `complete=false`, and the answer SHALL give the run's state.

#### Scenario: New CI run is completed
- **WHEN** a pipeline sends a report without a run ID
- **THEN** the new run is Completed with its totals, and cases without a result count as Not run

#### Scenario: Pipeline started from Flowplan reports
- **WHEN** a pipeline started with Run automated tests sends its report with the run's ID
- **THEN** the results are recorded, the run stops waiting for the pipeline, and it is Completed

#### Scenario: Several reports into one run
- **WHEN** two sharded jobs send their reports, the first with `complete=false` and the second with the run's ID and `complete=true`
- **THEN** the run stays In progress after the first and is Completed after the second

### Requirement: Mapping of outcomes
An imported passed test SHALL be recorded as Passed, a failure or error as Failed, and a skipped test as Skipped. A Failed result SHALL take the failure message and the first 10,000 characters of its details as actual output, and the job URL sent with the import as defect link. The recorded-by SHALL be the token's person, with the source CI and the pipeline name shown next to it.

#### Scenario: Failure with job link
- **WHEN** a test fails with "expected 400, got 500" and the import was sent with a job URL
- **THEN** the case is Failed with that message as actual output and the job URL as defect link, and it is shown as recorded by CI

#### Scenario: Failure without job link
- **WHEN** a test fails and the import has no job URL
- **THEN** the case is still recorded as Failed, without a defect link

### Requirement: Retries and flaky tests
When a report holds several attempts of the same test, the last attempt SHALL decide the result. A test that failed and then passed SHALL be recorded as Passed and marked Flaky. The report SHALL list flaky cases separately.

#### Scenario: Passed on retry
- **WHEN** TC-07 failed on the first attempt and passed on the second
- **THEN** TC-07 is Passed, marked Flaky, and the report lists it under Flaky

### Requirement: Manual and CI results in one run
A run SHALL be able to hold results from CI and from people. A newer result SHALL replace an older one for the same case, whatever its source. Each result SHALL show its source. A person SHALL be able to change a CI result while the run is in progress.

#### Scenario: Tester finishes a CI run
- **WHEN** CI recorded 30 cases of a run and a tester records the remaining 5 manual cases
- **THEN** the run's report counts all 35 results and shows which came from CI

### Requirement: Import limits and errors
An import SHALL be refused with 413 if it is larger than 10 MB, and with 400 if it cannot be read as JUnit XML or the JSON format, if it holds more than 5,000 tests, or if no test matches a case of the plan. XML SHALL be read without external entities or document type definitions. A refused import SHALL NOT change any run.

#### Scenario: Nothing matches
- **WHEN** a report's tests name no case ID and no Automation ID of the plan
- **THEN** the import is refused with 400, no run is created, and the answer lists the test names it saw (up to 50)

#### Scenario: Unsafe XML
- **WHEN** a report contains a DOCTYPE with an external entity
- **THEN** the import is refused with 400 and nothing outside the request is read

### Requirement: Filter a run by automation
The Start run dialog SHALL offer: all cases, manual cases (Manual, Both or empty), or automated cases (Automated or Both). The suite case counts SHALL follow the filter.

#### Scenario: Manual run
- **WHEN** a tester starts a run with "Manual cases" for a suite of 10 cases, 6 of them Automated
- **THEN** the run holds the 4 other cases

### Requirement: Check the link without recording
An import with `dryRun=true`, and the MCP tool for checking the link (which takes the report's content, up to 2 MB, and needs read access to the plan), SHALL match the tests exactly as a real import would. They SHALL answer with the matched cases, the unmatched tests, and the cases marked Automated or Both that no test matched, and SHALL NOT create or change a run, a result or Last result.

#### Scenario: Dry run from a laptop
- **WHEN** an agent signed in to MCP passes a local Playwright report to the check tool
- **THEN** it gets "TC-12 ← rejects a complaint …", the 2 tests without a case ID, and TC-31 as Automated without a test, and the plan has no new run

### Requirement: Setup guide for AI agents
The MCP server SHALL offer a read-only tool that returns setup instructions for one test plan, for a framework (Playwright, pytest, Jest, Cypress or .NET; Playwright by default) and a CI (GitHub Actions or Azure Pipelines). The instructions SHALL come from Flowplan itself, and case texts in the answer SHALL be marked as workspace data.

#### Scenario: Module off
- **WHEN** the Test plans module is off
- **THEN** the guide tool is not listed

### Requirement: Content of the setup guide
The guide SHALL hold:
- the framework's JUnit reporter configuration;
- the naming rule with the plan's case ID prefix;
- the import and dry-run calls with this plan's ID and the server's address;
- the pipeline step;
- that a Test results token for this plan goes into a CI secret and never into the repository;
- the Automated or Both cases with no matched test yet.

#### Scenario: Playwright on Azure Pipelines
- **WHEN** an agent asks for the guide of plan "Complaint handling" with Playwright and Azure Pipelines
- **THEN** it gets the `playwright.config.ts` reporter entry for JUnit, a test example named with `TC-`, an `azure-pipelines.yml` step that posts `results.xml` to this plan with `condition: always()` and the token as a secret variable, and the list of Automated cases still without a test

### Requirement: Setup prompt
The MCP server SHALL offer a prompt, which agents show as a slash command, that takes a test plan and optional framework and CI, and tells the agent to:
1. read the guide;
2. inspect or create the test project in the current repository;
3. write or adapt tests named with case IDs;
4. run them and check the link with a dry run;
5. add the pipeline step;
6. set Automation and Automation ID on the matched cases (only with the user's write access);
7. tell the user which secret to create.

#### Scenario: Start the setup
- **WHEN** a person runs the setup prompt for "Complaint handling" in their repository
- **THEN** the agent receives these steps for that plan and starts with the guide tool

### Requirement: Test cases for AI clients
The MCP server SHALL offer a read-only tool that lists a test plan's cases with their ID, suite, pre-conditions, steps, expected output, automation, Automation ID and Last result, limited to what the person may read.

#### Scenario: AI writes a test
- **WHEN** an AI client with a read token lists the cases of a plan
- **THEN** it gets each case's ID and steps, so the test it writes can name the case ID
