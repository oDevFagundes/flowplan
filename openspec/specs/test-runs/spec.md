# test-runs Specification

## Purpose

Running a test plan: starting a run for a build and environment, recording a result for each test case, keeping each run's history, and reporting the outcome when the run is done.

## Requirements

### Requirement: Start a run
A person with edit access to a test plan SHALL be able to start a run. A run SHALL have a name (required, up to 120 characters), a build or version (up to 80 characters), an environment (one of DEV, TST, ACC, PRD, or empty), a tester (the person starting it, changeable to another member) and the suites to include (all by default). The run SHALL include every test case of the chosen suites that the starting person can see. A run with no cases, or with more than 2,000 cases, SHALL be refused. Starting a run SHALL NOT change any test case.

#### Scenario: Start a run for two suites
- **WHEN** a person starts "Release 1.6 regression", build "1.6.0-rc1", environment TST, with the suites "Complaint intake" (4 cases) and "Closing and reporting" (2 cases)
- **THEN** the run is created with state In progress and 6 cases, each with result Not run, and the Runs view opens it in Execute mode on the first case

#### Scenario: No cases
- **WHEN** a person starts a run with suites that have no test cases
- **THEN** the run is not created and the person is told to choose at least one suite with test cases

#### Scenario: Too many cases
- **WHEN** a person starts a run whose chosen suites hold 2,400 test cases
- **THEN** the run is not created and the person is told that a run can hold up to 2,000 cases

#### Scenario: Read-only access
- **WHEN** a person who can only read the test plan opens the Runs view
- **THEN** they can open runs and reports, but they cannot start a run, record a result or complete a run

### Requirement: Each run keeps a copy of its cases
When a run starts, it SHALL keep a copy of every included test case: all its field values as they are at that moment. Execute mode and the report SHALL show the copy, not the current record. Editing or deleting a test case later SHALL NOT change a run that has already started. A case deleted after the run started SHALL still show in that run with its copied values.

#### Scenario: Case edited during a run
- **WHEN** a run is in progress and someone changes the Expected output of one of its test cases
- **THEN** the run still shows the Expected output from when it started, and the next run started shows the new text

#### Scenario: Case deleted after a run
- **WHEN** a test case that was part of a completed run is deleted
- **THEN** the run's report still lists it with its copied title and result

### Requirement: Record a result
In a run that is in progress, a person with edit access SHALL be able to record one result per case: Passed, Failed, Blocked or Skipped, with an optional actual output (up to 10,000 characters) and an optional defect link (a URL). A Failed result SHALL require a defect link. Each result SHALL store who recorded it and when. Recording a result again SHALL replace the earlier one. Several people SHALL be able to record results in the same run at the same time.

#### Scenario: Record a pass
- **WHEN** the tester presses P on case TC-001 in Execute mode
- **THEN** TC-001 is recorded as Passed with the tester and the current time, and Execute mode moves to the next case that has no result

#### Scenario: Failed without a defect link
- **WHEN** the tester chooses Failed on TC-005 with an empty defect link
- **THEN** nothing is recorded and the defect link field asks for a link

#### Scenario: Two testers
- **WHEN** two people record results on different cases of the same run at the same time
- **THEN** both results are saved

### Requirement: Execute mode
The Runs view SHALL open a run in Execute mode. It SHALL show the run's cases grouped by suite with their result, and the current case's suite, title, requirement, requirement link, pre-conditions, steps as a numbered list, and expected output. Keys P, F, B and S SHALL record Passed, Failed, Blocked and Skipped when focus is not in a text field. Every action SHALL also be reachable without the keyboard and work on phones.

#### Scenario: Keyboard
- **WHEN** focus is on the current case (not in Actual output or Defect link) and the tester presses B
- **THEN** the case is recorded as Blocked

#### Scenario: Jump to a case
- **WHEN** the tester selects TC-007 in the list of cases
- **THEN** TC-007 becomes the current case, showing its recorded result if it has one

### Requirement: Last result field
Each time a result is recorded, Flowplan SHALL set the test case's Last result field to that result if the run is the latest run that has a result for that case, ordered by run start. Deleting a run SHALL set Last result again from the remaining runs, or to Not run if none has a result for the case. If the Last result field was deleted or changed to another type, recording SHALL still work and SHALL NOT recreate the field.

#### Scenario: Older run edited
- **WHEN** a result is changed in a run that started before the latest run that also has a result for this case
- **THEN** Last result keeps the value from the latest run

#### Scenario: Run deleted
- **WHEN** the only run with a result for TC-009 is deleted
- **THEN** TC-009's Last result becomes Not run

### Requirement: Complete, rename and delete a run
A person with edit access SHALL be able to complete a run in progress. Cases without a result SHALL then count as Not run. Completing SHALL save the run's totals and completion time, after which results cannot be changed. A run's name, build and environment SHALL stay editable. A completed run SHALL be able to be reopened, which makes its results editable again. Deleting a run SHALL remove it and all its results after the person confirms in the page.

#### Scenario: Complete with open cases
- **WHEN** a run of 9 cases with 7 results is completed
- **THEN** the run is Completed, its report shows 2 Not run, and its results can no longer be changed

#### Scenario: Reopen
- **WHEN** a person reopens a completed run
- **THEN** the run is In progress again and results can be recorded

### Requirement: Run report
Each run SHALL have a report, shown in the Runs view by switching from Execute to Report and opened when a run is completed. It SHALL be available while the run is in progress, where it counts the results recorded so far. The report SHALL show:
- the pass rate: Passed ÷ (Passed + Failed + Blocked), rounded to a whole percent, or "–" when that sum is 0
- the count of Passed, Failed, Blocked, Skipped and Not run, and how many cases were executed
- every Failed and Blocked case with its actual output, requirement and defect link, Failed first
- compared with the previous run of the same plan (by start time): cases fixed (Failed or Blocked before, Passed now) and new failures (Passed before, Failed or Blocked now)
- the counts per suite
- a plain-text summary the person can copy, which names the run, build, environment, tester, the counts and each Failed and Blocked case with its defect link

#### Scenario: Report of a completed run
- **WHEN** a person opens the report of a run with 6 Passed, 1 Failed, 1 Blocked and 1 Skipped
- **THEN** it shows a pass rate of 75%, the counts, the failed and the blocked case with their defect links, and the counts per suite

#### Scenario: New failure since the previous run
- **WHEN** TC-006 was Passed in the previous run and is Failed in this one
- **THEN** the report lists TC-006 under new failures

#### Scenario: First run
- **WHEN** a run has no previous run
- **THEN** the report leaves out the comparison

### Requirement: Runs list
The Runs view SHALL list the plan's runs, newest first, with name, build, environment, start date, tester, a bar of results and the state (In progress or Completed). Selecting an In progress run SHALL open Execute mode, and selecting a Completed run SHALL open its report.

#### Scenario: Open a completed run
- **WHEN** a person selects a Completed run in the list
- **THEN** its report opens

### Requirement: Runs through the API and MCP
The API SHALL offer starting, recording, completing, reopening, updating, deleting and reading runs, with the same permissions and rules as the screen. The MCP server SHALL offer a read-only tool that returns a run's report and a list of a plan's runs. Results recorded through an API token SHALL store the token's person as who recorded them.

#### Scenario: Read a report through MCP
- **WHEN** an AI client with read access calls the report tool for a run
- **THEN** it gets the run's counts, pass rate, failed and blocked cases and the comparison with the previous run

#### Scenario: Record without edit access
- **WHEN** a client whose person can only read the plan sends a record command
- **THEN** the command is refused with 403 and nothing changes

### Requirement: Runs move with the page
Duplicating, exporting to a Flowplan archive, importing, trashing and restoring a test plan SHALL keep its runs and results with it. A copy or export SHALL leave out the results of records the person making it cannot read. Deleting the page for good SHALL delete its runs and results. A copy of a page made from a template SHALL start without runs.

#### Scenario: Duplicate
- **WHEN** a person duplicates a test plan with 2 runs
- **THEN** the copy has 2 runs with the same results on its own copied test cases, and the original's runs are unchanged

#### Scenario: Restore from trash
- **WHEN** a test plan with 3 runs is moved to the trash and restored
- **THEN** it has the same 3 runs with their results

### Requirement: Older app versions
An app version that does not know the Runs view SHALL keep showing the test plan's other views, and SHALL NOT remove its runs or results when it saves the database.

#### Scenario: Older client saves the database
- **WHEN** an older client changes a field of a test plan and saves
- **THEN** the runs and their results are unchanged
