# Spec Delta

## Purpose

Lets a test plan start the team's own GitHub Actions workflow or Azure Pipelines pipeline for a run, so automated tests can be started from Flowplan while the test code and its execution stay in the team's repository and CI.

## ADDED Requirements

### Requirement: Connect a pipeline
A person who can edit a test plan's settings SHALL be able to connect it to one pipeline: a GitHub Actions workflow (repository `owner/name`, workflow file, branch) or an Azure Pipelines pipeline (organization, project, pipeline ID, branch), with an access token. The token SHALL be stored encrypted, SHALL never be shown again or returned by any API, and SHALL be removed when the connection is removed.

#### Scenario: Connect Azure Pipelines
- **WHEN** a person connects organization "contoso", project "Complaints", pipeline 42, branch "main" with a personal access token
- **THEN** the connection is saved, the settings show the pipeline and "Token saved", and the token itself is not shown

#### Scenario: Token never returned
- **WHEN** any client reads the test plan's settings through the API or MCP
- **THEN** the answer contains the pipeline details but not the token

### Requirement: Allowed servers
The connection SHALL use only `api.github.com` and `dev.azure.com` (and `*.visualstudio.com`), plus GitHub Enterprise or Azure DevOps Server hosts that the administrator allowed. Internal network addresses SHALL be refused unless the administrator allowed them.

#### Scenario: Server not allowed
- **WHEN** a person connects a GitHub Enterprise server that the administrator has not allowed
- **THEN** the connection is refused and names the setting that allows it

### Requirement: Start the pipeline for a run
With a connected pipeline, the Start run dialog SHALL offer "Run automated tests". It SHALL start the run with the chosen suites and filter, then start the pipeline on its branch with the inputs `flowplan_run` (run ID) and `environment` (when chosen) – the two the setup guide's workflow declares, since GitHub and Azure refuse inputs a pipeline does not declare. The run SHALL show "Waiting for pipeline" with a link to the pipeline until the first import into it arrives.

#### Scenario: Start from Flowplan
- **WHEN** a tester chooses Run automated tests for the suite "Complaint intake" on TST
- **THEN** a run is created, the pipeline is started with that run's ID, and the run shows Waiting for pipeline with a link to the pipeline run

#### Scenario: Results arrive
- **WHEN** the pipeline sends its results with that run ID
- **THEN** the results are recorded in the run and Waiting for pipeline is no longer shown

### Requirement: Pipeline errors
If the pipeline cannot be started (bad token, missing workflow, no permission, server not reachable), the run SHALL still be created, SHALL show the error from the server in a short form, and SHALL offer to try again. The error SHALL NOT include the token.

#### Scenario: Expired token
- **WHEN** the provider answers 401 when the pipeline is started
- **THEN** the run is created, shows "The pipeline could not be started: the token was refused", and offers Try again

### Requirement: Link to a case's script
With a connected pipeline, a case with an Automation ID that contains a file path SHALL show a link to that file in the repository on the connected branch.

#### Scenario: Open the script
- **WHEN** case TC-30 has Automation ID `tests/complaints.spec.ts › closes a complaint` and the plan is connected to GitHub `contoso/complaints` on `main`
- **THEN** TC-30 shows a link to `https://github.com/contoso/complaints/blob/main/tests/complaints.spec.ts`

### Requirement: Module switch and permissions
The pipeline connection and Run automated tests SHALL be available only when the Test plans module is on. Only people with edit access to the plan SHALL start a pipeline. Every connect, disconnect and pipeline start SHALL be written to the audit log without the token.

#### Scenario: Reader
- **WHEN** a person with read access opens the Start run dialog
- **THEN** they cannot start a run or the pipeline

#### Scenario: Audit
- **WHEN** a person starts the pipeline from a run
- **THEN** the audit log shows who started which pipeline for which run, without the token
