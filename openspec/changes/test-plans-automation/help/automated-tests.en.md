---
keywords: automated tests, CI, pipeline, JUnit, Playwright, pytest, Jest, Cypress, GitHub Actions, Azure Pipelines, token, flaky
---

# Automated tests

Your automated tests stay in your repository and run in your pipeline. Flowplan receives their results into a [test plan](test-plans), in the same runs, reports and Last result as manual testing.

## Link a test to a test case

Every test case has an ID such as `TC-12`. Put it in the test's name: `test("TC-12 rejects a complaint without a batch number", …)`. A tag or property with the ID works too, and so does `tc_12` in Python test names. Alternatively, set the case's **Automation ID** to the test's full name (`file › name`).

Mark each case's **Automation** as Manual, Automated or Both. **Start run** can then include only manual or only automated cases.

## Create a token for the pipeline

**Settings → API → Send test results only (CI)**, choose the test plan and how long it is valid (90 days by default). The token (`fpr_…`) can do nothing but send results to that one plan. Everything else refuses it. Store it as a secret of your pipeline, named `FLOWPLAN_TEST_TOKEN`, never in the repository.

## Send the results

Let your test tool write a JUnit XML report (Playwright `junit` reporter, pytest `--junitxml`, `jest-junit`, Maven Surefire, Cypress, .NET loggers), then post it after the tests. The step must also run when tests fail:

```yaml
# GitHub Actions
- name: Send results to Flowplan
  if: always()
  env:
    FLOWPLAN_TEST_TOKEN: ${{ secrets.FLOWPLAN_TEST_TOKEN }}
  run: |
    curl --fail-with-body -sS -X POST "https://flowplan.example.com/api/test-runs/import" \
      --url-query "page=<test plan ID>" --url-query "pipeline=$GITHUB_WORKFLOW" \
      --url-query "job=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" \
      -H "Authorization: Bearer $FLOWPLAN_TEST_TOKEN" -H "Content-Type: application/xml" \
      --data-binary @results.xml
```

In Azure Pipelines the same step runs with `condition: always()`. Map the secret variable into `env` (`FLOWPLAN_TEST_TOKEN: $(FLOWPLAN_TEST_TOKEN)`), because Azure does not pass secret variables to a script otherwise.

Each report starts a new run marked **CI**, or with `run=<id>` goes into an open run. A run the report started, or one started with **Run automated tests**, is **Completed** once its results are in; a run a person started stays **In progress**. Add `complete=false` to keep a run open for more reports (for example sharded jobs) and `complete=true` to the last one.
- A failed test keeps its error as the actual output and the job link as the defect link.
- A test that failed and then passed on a retry counts as passed and is marked **Flaky** – when the report shows the retry (Surefire, pytest-rerunfailures, repeated test cases). Playwright's JUnit report does not, so there it is a plain pass.
- Tests that match no case are listed under **Tests without a test case**.

A person can still record or change results in a run that is in progress, or **Reopen** a completed one first.

## Check the link first

Add `dryRun=true` to see which test reaches which case without recording anything. AI assistants can do the same with the MCP tool `check_test_link`.

## Let an AI assistant set it up

Over MCP, run the prompt **setup_test_automation** (in Claude Code: `/flowplan:setup_test_automation`) in your repository. It gets the setup guide for your framework and CI (`get_test_automation_guide`), writes tests named with the case IDs (`list_test_cases`), checks the link, and adds the pipeline step. You create the token yourself.

## Start the pipeline from Flowplan

In the test plan's **… → Pipeline for automated tests**, connect a GitHub Actions workflow or an Azure Pipelines pipeline with an access token:
- GitHub: a fine-grained token for that repository with "Actions: Read and write";
- Azure: a personal access token with "Build: Read & execute".

**Start run → Run automated tests** then starts the pipeline with the inputs `flowplan_run` and `environment`. Declare both in the workflow (`workflow_dispatch` inputs) or pipeline (`parameters`), and pass `run=$flowplan_run` when sending the report. The run shows **Waiting for the pipeline** until its results arrive, or why it could not start, with **Try again**. A case whose Automation ID starts with its file links to the test in the repository.

> [!ADMIN]
> Behind a login wall (a reverse proxy with forward authentication), let exactly `/api/test-runs/import` through without the login, the way `/api/mcp` is. The route only accepts a Test results token, ignores cookies and identity headers, and allows 30 imports a minute per token. GitHub Enterprise and Azure DevOps Server need `TEST_PIPELINE_ALLOWED_HOSTS`.
