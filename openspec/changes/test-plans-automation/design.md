# Design

## Context

See proposal.md for the motivation and specs/ for the behaviour. This change builds on `add-test-plans`. The pieces it relies on:

- **Runs and results**: `test_runs` and `test_results` in `lib/db.ts`, and `testRunCommand`, `syncLastResult` and `testRunDetail` in `lib/test-runs.ts`. A result row holds the case's snapshot. Last result is written straight into the row by option position (`TEST_RESULT_ORDER`).
- **Case numbers**: the `id` field type with a `prefix` (`lib/ticket-ids.ts`, `TICKET_REF`) is already used for ticket numbers such as `WEB-123`.
- **Git connections**:
  - `lib/git-integration.ts` receives webhooks per database;
  - `lib/issue-sync.ts` holds workspace connections in `issue_connections`, for GitHub, GitLab and Forgejo only, with a `CHECK` on `provider`;
  - tokens are kept with `lib/sealed-values.ts` / `lib/secret-box.ts`;
  - outgoing calls go through `lib/safe-fetch.ts`, with allowed hosts from `ISSUE_SYNC_ALLOWED_HOSTS`.
- **Reads and writes**: `POST /api/command` refuses read-only tokens. Reads are GET routes in `app/api/[...path]/handler.ts`.
- **XML**: `htmlparser2` is already a dependency. In `xmlMode` it does not resolve DTDs or external entities.

## Goals / Non-Goals

**Goals:**
- A pipeline needs one HTTP call with a Test results token, and no Flowplan-specific test reporter.
- Pipeline results reuse the run, report and Last result code paths unchanged, apart from a source marker.
- Starting a pipeline is a thin, optional layer. The import works without it, with any CI.

**Non-Goals:**
- A Flowplan GitHub Action or Azure DevOps extension. The help page shows a `curl` step. A packaged action can come later.
- Polling the pipeline's status. The run waits for the import; it does not follow the CI job.
- Webhooks from CI into Flowplan, other than the import call itself.

## Decisions

### 1. Match by case ID in the test name, then by Automation ID
Developers already name tests. Adding `TC-12` to a name or tag is the smallest change for them, and survives renames of files and describe blocks. Automation ID is checked first because it is explicit: when a person set it, it wins.

Matching works as follows:
- Automation ID: an exact comparison after trimming and collapsing whitespace. JUnit's `classname` and `name` are joined with ` › `. A JSON entry gives `name` directly.
- Case IDs: every `TICKET_REF` match in the name, plus `<property name="tags">` or JSON `tags`, is kept when its prefix equals the plan's ID field prefix. The first one that resolves to a row of this page is used.

*Alternative:* a mapping file in the repository. Rejected because it gets out of date and needs a parser per tool.
*Alternative:* match by title. Rejected because titles change and are not unique.

### 2. One import endpoint, not a command
Endpoint: `POST /api/test-runs/import?page=&run=&name=&build=&env=&job=&pipeline=`, with the raw body as `application/xml` or `application/json`, in `app/api/[...path]/handler.ts`.
- The raw body keeps the CI step to a single `curl --data-binary @results.xml`. `/api/command` takes JSON, so the report would have to be escaped.
- The handler accepts only a Test results token bound to `page` (decision 11), then checks the creator with `requirePage(user, page, true)`, `requireUnlocked` and `requireModule("testplans")`, as `write()` does. It then calls `importResults` in `lib/test-runs.ts` inside one transaction.
- The body is read with a 10 MB cap before parsing, and refused with 413 beyond it.

*Alternative:* `testrun.import` on `/api/command` with the XML in a string. It is kept only as the internal name used for the audit entry.

### 3. Parsing in `lib/test-import.ts`
- **JUnit**: `htmlparser2` in `xmlMode`. The import is refused if the body contains `<!DOCTYPE` or `<!ENTITY`.
  - It walks `testsuite/testcase`, reading `failure|error` (message attribute and text), `skipped`, `system-out` (ignored) and `properties`.
  - It accepts the forms written by Playwright, Jest (`jest-junit`), pytest, Maven Surefire, NUnit/xUnit converters and Azure's `PublishTestResults` input.
  - Retries:
    - testcases with the same `classname › name` count as attempts, and the last one wins;
    - Surefire's `flakyFailure`/`rerunFailure` and pytest-rerunfailures' `rerun` elements count as attempts too. *Found in the end-to-end check:* Playwright's JUnit reporter writes a test that passed on a retry as a plain pass, with no trace of the retry, so Flowplan cannot mark Playwright tests flaky from JUnit; the setup guide says so.
- **JSON**: zod schema `{ tests: [{ name, status: "passed"|"failed"|"skipped", message?, details?, tags?, attempts? }] }`, at most 5,000 entries.
- **Output**: a list of `{ ref, status, message, details, tags, attempts, flaky }`, independent of the format.

### 4. Storage: columns on existing tables, one new table
```
test_runs    + source TEXT NOT NULL DEFAULT 'manual'   -- 'manual' | 'ci' | 'pipeline'
             + pipeline TEXT NULL                      -- JSON {provider, name, url, state, error}
test_results + source TEXT NOT NULL DEFAULT 'manual'   -- 'manual' | 'ci'
             + attempts INTEGER NOT NULL DEFAULT 1
             + automation_ref TEXT NULL                -- the test name that matched
             -- flaky = attempts > 1 AND status = 'passed'
test_pipelines(page_id PK → pages CASCADE, provider 'github'|'azure',
               config JSON, token TEXT (sealed), created_by, created_at, updated_at)
```
- Columns are added with `ALTER TABLE … ADD COLUMN` guarded by `PRAGMA table_info`, like the `databases.settings` column.
- They are added to `postgres-schema.json` too.
- `SCHEMA_VERSION` changes only if the schema check (`npm run check:standalone`) demands it for added columns. Task 1.1 settles this.

*Alternative:* add `azure` to `issue_connections`. Rejected because that table is for the two-way issue sync, its provider `CHECK` would need a table rebuild, and a test plan needs a pipeline and not an issue mapping. Keeping pipelines per page also means they move, trash and delete with the page.

### 5. Import into a new or an existing run
- **Without `run`**: the import builds a run from the matched rows only, through the same code that `testrun.start` uses (snapshot, ordering, the 2,000-case limit, hidden rows of the token's person), with `source='ci'`. It then records the results.
- **With `run`**: the run must be `active` and belong to the page. Cases not in the run are listed as `notInRun`, and not added.
- **Recording**: results are written directly, with no per-row version check; a newer write wins, as the spec requires. `syncLastResult` runs once for all touched rows, and one live update event is sent.
- **Completing**: after recording, the run is completed through the same code as `testrun.complete` (totals, completion time, Not run for open cases) when the import created it or its `source` is `pipeline`. A run a person started stays active, since people may still record manual cases. `complete=true|false` overrides the default; `complete=false` lets sharded jobs send several reports into one run, the last one with `complete=true`. A completed run can be reopened as before.
- **Response**: `{ run, state, recorded, passed, failed, skipped, flaky, unmatched: [names ≤ 50], notInRun: [...] }`.

### 6. Who recorded a CI result
`recorded_by` is the token's person, so permissions and the audit trail stay as they are. `source='ci'` and the run's `pipeline.name` make the UI show "CI · Nightly" instead of the person's name. Teams are told to create a dedicated user for the token, e.g. "CI bot".

### 7. Starting a pipeline
`testrun.trigger` runs `testrun.start` with the dialog's choices and `source='pipeline'`, then calls the provider:
- **GitHub**: `POST /repos/{owner}/{repo}/actions/workflows/{file}/dispatches` with `{ ref, inputs: { flowplan_run, environment } }` (*changed during apply:* GitHub answers 422 for inputs the workflow does not declare, and Azure refuses undeclared template parameters, so only the two inputs the setup guide's workflow declares are sent). The answer is 204 and has no run URL, so the run links to the workflow's runs page.
- **Azure Pipelines**: `POST https://dev.azure.com/{org}/{project}/_apis/pipelines/{id}/runs?api-version=7.1` with `{ resources: { repositories: { self: { refName } } }, templateParameters: { flowplan_run, environment } }`, using Basic auth with the PAT. The answer contains `_links.web.href`, which is stored as the run's pipeline URL.

The call goes through `safeFetch` with a 15-second timeout, outside the database transaction. Its outcome is written to `test_runs.pipeline` as either `state: waiting` with a URL, or `state: error` with a short error such as "the token was refused" for 401 or 403. The first import into the run sets `state: received`. Try again calls the provider again for the same run.

Allowed hosts:
- always `api.github.com`, `dev.azure.com` and `*.visualstudio.com`;
- others only from `TEST_PIPELINE_ALLOWED_HOSTS`, with the existing `ISSUE_SYNC_ALLOWED_HOSTS` also accepted;
- private addresses only with `ISSUE_SYNC_ALLOW_PRIVATE`.

*Alternative:* trigger the pipeline through Flowplan workflows (HTTP node). Rejected as the main path because the run and pipeline state should be shown in the Runs view and the token should be sealed per plan. A workflow can still call the import.

### 8. Settings panel and UI
- **Pipeline connection**: a new section in the database's settings (next to the Git connection) for test plans only. It shows provider, repository or project, workflow or pipeline, branch, and "Token saved" or "No token". The commands are `testpipeline.connect` and `testpipeline.disconnect`.
- **Start run dialog**:
  - an Automation filter (All, Manual, Automated);
  - a Run automated tests button next to Start, shown when a pipeline is connected;
  - the suite counts follow the filter.
- **Runs view**:
  - a CI or Pipeline badge in the runs list;
  - "CI · name" as the recorder;
  - a Flaky marker;
  - a Waiting for pipeline banner with a link and Try again;
  - in the report, Flaky and Unmatched sections. Unmatched names come from the last import and are kept in `test_runs.pipeline.unmatched`, at most 50.
- **Script link**: when an Automation ID starts with a path ending in a test file extension, the link is `{repoWeb}/blob/{branch}/{path}` on GitHub and `…/_git/{repo}?path=/{path}&version=GB{branch}` on Azure.

### 9. New fields in `testPlanSetup`
- `key` (type `id`, prefix `TC`) is added first in the field order.
- `automation` (select: Manual, Automated, Both) and `automationId` (text) are added after `link`.

Existing plans are not migrated. The import finds the ID field by type `id` (the first one) rather than by its field id, so a plan where someone added an ID field by hand also works.

### 10. Guide tool, setup prompt and dry run
- **`get_test_automation_guide`** (in `lib/test-automation-guide.ts`) puts together Markdown from fixed templates in the code, one per framework and one per CI. It fills in:
  - the server's public URL and the plan's page ID;
  - the ID field's prefix;
  - the import and dry-run `curl` lines;
  - the list of Automated or Both cases without a matched test (rows whose `automation_ref` was never set in any result), wrapped with `thirdPartyText` because case titles are workspace data.

  The templates are kept in the code and versioned with the importer, so the guide never describes a format the importer does not accept. A test asserts that each template's sample report imports cleanly.
- **Framework templates.** Each one names the tool's own JUnit output:
  - Playwright: `reporter: [["junit", { outputFile: "results.xml" }]]`;
  - pytest: `--junitxml=results.xml`;
  - Jest: `jest-junit`;
  - Cypress: the `junit` reporter;
  - .NET: `JunitXml.TestLogger`.
- **CI templates:**
  - GitHub Actions: `if: always()`, `secrets.FLOWPLAN_TOKEN`, job URL from `github.server_url/repository/actions/runs/run_id`;
  - Azure Pipelines: `condition: always()`, a secret variable mapped into `env`, job URL from `System.CollectionUri`, `System.TeamProject` and `Build.BuildId`;
  - both also pass `run=${flowplan_run}` when the pipeline was started from Flowplan.
- **`setup_test_automation`** is a built-in prompt next to `summarize_page` in `prompts/list` / `prompts/get`, with the arguments `pageId`, `framework` and `ci`. Its text is the step list from the spec. It only tells the agent which tools to call (`get_test_automation_guide`, the dry run, `update_record`). Flowplan writes nothing to the repository itself.
- **Dry run** is the same import code that stops after matching: the answer is returned before anything is written. It is reached two ways:
  - `dryRun=true` on the import route, with the plan's Test results token, so CI can check before it records;
  - the MCP tool `check_test_link` (`pageId`, `report` as text up to 2 MB, `format`), which needs only read access. Agents are already signed in to MCP through Keycloak or an API token, so they need no Test results token during setup.

*Alternative:* a skill in the workspace skills catalog (`list_skills`). Rejected as the default because skills are written by workspace owners, and this guide must change together with the importer. Owners can still add their own skill on top.

### 11. Test results token
- **Its own table, `test_result_tokens`** (id, user, page → pages ON DELETE CASCADE, name, token hash, prefix, created, last used, expires). *Changed during apply:* `api_tokens.scope` has `CHECK(scope IN ('read','write','clipper'))`. Widening it means rebuilding that table in SQLite, and the PostgreSQL schema sync adds tables and columns but does not change an existing CHECK, so existing PostgreSQL instances would refuse the new scope. A table of its own needs neither, makes the token deny-by-default by construction (`identityFromApiToken` never reads it), and is deleted with its plan.
- `createApiToken` accepts `scope: "testresults"` with `pageId`. The creator needs edit access to that page, the page must be a test plan, and the module must be on. `days` defaults to 90, at most 365, and `ai` / `marketplaceCheck` are forced off.
- **Deny by default.** The general lookup (`identityFromApiToken`) only reads `api_tokens`, so a Test results token is unknown to `/api/command`, GET routes and `/api/mcp` (401). Only the import route looks it up in `test_result_tokens` (`lib/test-result-tokens.ts`), and compares its page with the import's `page`.
- **Token-only auth on the route.** The import handler reads only the `Authorization` header; it never calls `sessionIdentityFromRequest` or the proxy sign-in (`AUTH_PROXY_*`).
- **Rate limit.** An in-memory sliding window per token id (30 a minute), like the other per-token limits in the app.
- **UI.** Settings → API gets a fourth choice, "Test results (CI)", with a test plan picker (test plans the person can edit). The token list shows the plan's title. The new token is shown with a copy button and the import URL for that plan.
- **Audit.** `account.token_created` names the scope and the plan.

*Alternative:* a Keycloak service account (client credentials) for CI. Rejected for now: CI would still keep a client secret; Flowplan would have to map that client to a person and a plan; and only `/api/mcp` takes Keycloak tokens today. Agents keep signing in to MCP with Keycloak.
*Alternative:* general per-page or per-permission scopes for all tokens. Left for a later change; this one adds a single, narrow kind.

### 12. Exposing the import behind Coolify's login wall
`docker-compose.yml` gets a router like `flowplan-mcp`:

```yaml
- traefik.http.routers.flowplan-testimport.rule=Host(`flowplan.odevfagundes.com`) && Path(`/api/test-runs/import`)
- traefik.http.routers.flowplan-testimport.priority=1000
- traefik.http.routers.flowplan-testimport.entrypoints=https
- traefik.http.routers.flowplan-testimport.tls=true
- traefik.http.routers.flowplan-testimport.tls.certresolver=letsencrypt
- traefik.http.routers.flowplan-testimport.middlewares=sso-strip-identity@file
- traefik.http.routers.flowplan-testimport.service=flowplan-mcp
```

The router matches the exact path, never a prefix, so nothing else leaves the login wall. IP allowlisting is not used, because GitHub-hosted runners have changing addresses; self-hosted agents could add Traefik's `ipAllowList`. The help page explains this for other reverse proxies.

## Risks / Trade-offs

- [Case ID collides with another prefix in a test name, e.g. `JIRA-12`] → Only the plan's own prefix counts.
- [A pipeline sends results for the wrong plan] → Nothing matches and the import is refused with 400, or matches are few and listed in the answer. The token's person must also have edit access.
- [A public import path] → Test results tokens only, bound to one plan, deny-by-default elsewhere, 30 a minute, 10 MB, and identity headers stripped by Traefik and ignored by the route.
- [Large reports] → 10 MB and 5,000 tests caps. The parser streams, and results are written in one transaction with prepared statements.
- [A PAT with too broad scope] → The help page asks for the narrowest scope: GitHub fine-grained "Actions: write" on one repository; Azure "Build: read & execute". The token is never shown again.
- [GitHub dispatch has no run id] → Only the workflow runs page is linked. The run is matched by `flowplan_run`, which the workflow passes back on import.
- [An older server ignores the new columns] → They have defaults, and older servers never read them.

## Migration Plan

1. Add the columns and `test_pipelines` in a migration step after `migrateTestRuns`. It is additive, and a rollback leaves unused columns.
2. Ship the import first (tasks 1–3). It works with any CI on its own.
3. Ship the pipeline connection (task 4) behind the same module.

## Open Questions

- Should a packaged GitHub Action / Azure DevOps task wrap the `curl` step? Defer until people use the import.
