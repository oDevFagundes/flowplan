---
keywords: test plan, test cases, test run, QA, regression, functional testing, suite, report
---

# Test plans

Plan functional tests in a database: test cases grouped in suites, linked to the stories they test, and runs that record what passed. A test plan is an ordinary [database](databases), so filters, views, dashboards and CSV export work with it as well.

## Create a test plan

**New page → Database → Kind: Test plan.** You can choose a **Requirements** database, for example your user stories. The plan then gets a Requirement relation to it. If you choose none, the plan has only the Requirement link (a URL, such as a Jira issue), and you can add a relation later.

Each record is a test case with Title, Suite, Priority, Pre-conditions, Steps (one per line), Expected output, Requirement, Requirement link and Last result. The view **Test cases** groups them by suite.

## Suites

**New suite** in the Test cases view adds a suite, and it appears as an empty group straight away. A name that already exists is refused. To move a case into another suite, change its Suite.

## Run the tests

In the view **Runs**, choose **Start run** and give the run a name, a build or version, an environment, a tester and the suites to include. The run keeps a copy of each test case as it is at the start, so later edits don't change it.

**Execute** shows one case at a time: its pre-conditions, numbered steps and expected output. Record **Passed**, **Failed**, **Blocked** or **Skipped** with the buttons or the keys ++P++, ++F++, ++B++ and ++S++ (not while you type in a field). A failed result needs a link to the defect. Several people can record results in the same run at the same time.

The page address keeps the open run, so a link or a reload opens it again.

## The report

**Complete run** opens the report:

- the pass rate: Passed ÷ (Passed + Failed + Blocked)
- the counts per result, including Not run
- the failed and blocked cases with their actual output and defect link
- what was fixed and what newly failed since the previous run
- the results per suite
- **Copy summary**, as plain text for a chat or a ticket

The report is also available while the run is in progress. **Reopen** makes a completed run editable again.

## Last result

Flowplan sets each test case's **Last result** from the newest run that has a result for it. You can filter, group and chart test cases by it like any select property.

## Coverage of requirements

Add a view of the test plan grouped by **Requirement**. Each group is a story with its test cases and their last result.

## Copies, archives and the API

Duplicating a test plan and the workspace archive keep its runs. A page made from a template starts without runs. Results of records you can't see stay behind.

The API (the `testrun.*` commands, `GET /api/test-runs` and `GET /api/test-run`) and the MCP tools `list_test_runs` and `test_run_report` read and record runs.

> [!ADMIN]
> Test plans can be switched off in **Settings → Features**, or for the whole instance in the administration. Existing runs and their results are kept.
