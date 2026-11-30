// The setup guide an AI agent gets for automated tests of a test plan
// (MCP get_test_automation_guide and the prompt setup_test_automation;
// openspec test-plans-automation, design §10). Fixed templates from here,
// one per framework and CI, filled with the plan's address, ID and case ID
// prefix – never workspace text, except the list of cases still without a
// test, which the caller passes in already marked as data. Each framework
// carries a sample of the report its setup writes; a test imports every
// sample in a dry run, so the guide never describes a report the importer
// does not read.

export const GUIDE_FRAMEWORKS = ["playwright", "pytest", "jest", "cypress", "dotnet"] as const;
export const GUIDE_CIS = ["github", "azure"] as const;
export type GuideFramework = (typeof GUIDE_FRAMEWORKS)[number];
export type GuideCi = (typeof GUIDE_CIS)[number];

type Framework = {
  label: string;
  setup: string;
  naming: string;
  run: string;
  // The report the run writes, with {ID} for one of the plan's case IDs.
  sample: string;
};

// {P} is the plan's case ID prefix (e.g. TC), {N} a number.
const FRAMEWORKS: Record<GuideFramework, Framework> = {
  playwright: {
    label: "Playwright",
    setup: [
      "Playwright writes JUnit XML itself. In `playwright.config.ts`:",
      "```ts",
      'import { defineConfig } from "@playwright/test";',
      "export default defineConfig({",
      '  reporter: [["list"], ["junit", { outputFile: "results.xml" }]],',
      "  retries: process.env.CI ? 2 : 0,",
      "});",
      "```",
      "Playwright's JUnit report does not say when a test passed only on a retry: such a test arrives as passed, not flaky.",
    ].join("\n"),
    naming: ["```ts", 'test("{P}-12 rejects a complaint without a batch number", async ({ page }) => {', "  // …", "});", "```"].join("\n"),
    run: "npx playwright test",
    sample: `<testsuites><testsuite name="complaints.spec.ts" tests="1"><testcase name="{ID} rejects a complaint without a batch number" classname="complaints.spec.ts" time="0.4"></testcase></testsuite></testsuites>`,
  },
  pytest: {
    label: "pytest",
    setup: ["pytest writes JUnit XML with `--junitxml`. Retries with `pytest-rerunfailures` (`--reruns 2`) are reported as flaky.", "```ini", "# pytest.ini", "[pytest]", "junit_family = xunit2", "```"].join("\n"),
    naming: [
      "Put the case ID in the test's name (`tc_12` works too), or record it as a property:",
      "```python",
      "def test_{p}_12_rejects_without_batch():",
      "    ...",
      "",
      "def test_rejects_without_batch(record_property):",
      '    record_property("testcase", "{P}-12")',
      "    ...",
      "```",
    ].join("\n"),
    run: "pytest --junitxml=results.xml",
    sample: `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" tests="1"><testcase classname="tests.test_complaints" name="test_rejects_without_batch" time="0.1"><properties><property name="testcase" value="{ID}" /></properties></testcase></testsuite></testsuites>`,
  },
  jest: {
    label: "Jest",
    setup: [
      "Jest needs the `jest-junit` reporter: `npm install --save-dev jest-junit`. In `jest.config.js`:",
      "```js",
      "module.exports = {",
      '  reporters: ["default", ["jest-junit", { outputName: "results.xml" }]],',
      "};",
      "```",
    ].join("\n"),
    naming: ["```js", 'test("{P}-12 rejects a complaint without a batch number", () => {', "  // …", "});", "```"].join("\n"),
    run: "npx jest --ci",
    sample: `<testsuites name="jest tests" tests="1"><testsuite name="Complaints" tests="1"><testcase classname="Complaints {ID} rejects a complaint without a batch number" name="Complaints {ID} rejects a complaint without a batch number" time="0.2"></testcase></testsuite></testsuites>`,
  },
  cypress: {
    label: "Cypress",
    setup: [
      "Cypress writes one JUnit file per spec; merge them into one report (`npm install --save-dev junit-report-merger`). In `cypress.config.js`:",
      "```js",
      "module.exports = {",
      '  reporter: "junit",',
      '  reporterOptions: { mochaFile: "results/results-[hash].xml" },',
      "};",
      "```",
    ].join("\n"),
    naming: ["```js", 'it("{P}-12 rejects a complaint without a batch number", () => {', "  // …", "});", "```"].join("\n"),
    run: 'npx cypress run && npx jrm results.xml "results/*.xml"',
    sample: `<testsuites name="Mocha Tests" tests="1"><testsuite name="Complaints" tests="1"><testcase name="Complaints {ID} rejects a complaint without a batch number" classname="{ID} rejects a complaint without a batch number" time="0.3"></testcase></testsuite></testsuites>`,
  },
  dotnet: {
    label: ".NET (xUnit, NUnit, MSTest)",
    setup: ["Add the JUnit logger to the test project: `dotnet add package JunitXml.TestLogger`."].join("\n"),
    naming: [
      "Put the case ID in the display name, or start the method name with it (`{P}_12_…` works too):",
      "```csharp",
      '[Fact(DisplayName = "{P}-12 rejects a complaint without a batch number")]',
      "public void RejectsWithoutBatch() { /* … */ }",
      "```",
    ].join("\n"),
    run: 'dotnet test --logger "junit;LogFilePath=results.xml"',
    sample: `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="Complaints.Tests.dll" tests="1"><testcase classname="Complaints.Tests.ComplaintTests" name="{ID} rejects a complaint without a batch number" time="0.05"></testcase></testsuite></testsuites>`,
  },
};

export const GUIDE_SAMPLES = Object.fromEntries(GUIDE_FRAMEWORKS.map((f) => [f, FRAMEWORKS[f].sample])) as Record<GuideFramework, string>;

function ciStep(ci: GuideCi, run: string, origin: string, pageId: string) {
  const url = `${origin}/api/test-runs/import`;
  if (ci === "github")
    return [
      "In `.github/workflows/tests.yml`, after the tests (the step runs also when tests fail):",
      "```yaml",
      "on:",
      "  push:",
      "  workflow_dispatch:",
      "    inputs:",
      "      flowplan_run: { description: Flowplan run to report into, required: false }",
      "      environment: { description: Environment, required: false }",
      "jobs:",
      "  tests:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "      # … install dependencies …",
      "      - name: Run tests",
      `        run: ${run}`,
      "      - name: Send results to Flowplan",
      "        if: always()",
      "        env:",
      "          FLOWPLAN_TEST_TOKEN: ${{ secrets.FLOWPLAN_TEST_TOKEN }}",
      "          RUN: ${{ inputs.flowplan_run }}",
      "          ENVIRONMENT: ${{ inputs.environment }}",
      "        run: |",
      `          curl --fail-with-body -sS -X POST "${url}" \\`,
      `            --url-query "page=${pageId}" \\`,
      '            --url-query "pipeline=$GITHUB_WORKFLOW" \\',
      '            --url-query "build=$GITHUB_SHA" \\',
      '            --url-query "job=$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID" \\',
      '            ${RUN:+--url-query "run=$RUN"} ${ENVIRONMENT:+--url-query "env=$ENVIRONMENT"} \\',
      '            -H "Authorization: Bearer $FLOWPLAN_TEST_TOKEN" \\',
      '            -H "Content-Type: application/xml" \\',
      "            --data-binary @results.xml",
      "```",
      "Add the token as a repository secret named `FLOWPLAN_TEST_TOKEN` (Settings → Secrets and variables → Actions).",
    ].join("\n");
  return [
    "In `azure-pipelines.yml`, after the tests (the step runs also when tests fail):",
    "```yaml",
    "parameters:",
    "  - name: flowplan_run",
    "    type: string",
    "    default: ''",
    "  - name: environment",
    "    type: string",
    "    default: ''",
    "steps:",
    "  # … install dependencies …",
    `  - script: ${run}`,
    "    displayName: Run tests",
    "  - script: |",
    `      curl --fail-with-body -sS -X POST "${url}" \\`,
    `        --url-query "page=${pageId}" \\`,
    '        --url-query "pipeline=$(Build.DefinitionName)" \\',
    '        --url-query "build=$(Build.BuildNumber)" \\',
    '        --url-query "job=$(System.CollectionUri)$(System.TeamProject)/_build/results?buildId=$(Build.BuildId)" \\',
    '        ${RUN:+--url-query "run=$RUN"} ${ENVIRONMENT:+--url-query "env=$ENVIRONMENT"} \\',
    '        -H "Authorization: Bearer $FLOWPLAN_TEST_TOKEN" \\',
    '        -H "Content-Type: application/xml" \\',
    "        --data-binary @results.xml",
    "    displayName: Send results to Flowplan",
    "    condition: always()",
    "    env:",
    "      FLOWPLAN_TEST_TOKEN: $(FLOWPLAN_TEST_TOKEN)",
    "      RUN: ${{ parameters.flowplan_run }}",
    "      ENVIRONMENT: ${{ parameters.environment }}",
    "```",
    "Add the token as a secret pipeline variable named `FLOWPLAN_TEST_TOKEN` (Pipelines → Edit → Variables → Keep this value secret). Secret variables reach a script only through `env`, as above.",
  ].join("\n");
}

export function buildTestAutomationGuide(input: {
  origin: string;
  pageId: string;
  planTitle: string;
  prefix: string | null;
  framework: GuideFramework;
  ci: GuideCi;
  // The cases marked Automated or Both that no pipeline reported on yet –
  // already marked as workspace data by the caller.
  missing: string;
  missingCount: number;
}) {
  const f = FRAMEWORKS[input.framework];
  const prefix = input.prefix || "TC";
  const fill = (text: string) => text.replaceAll("{P}", prefix).replaceAll("{p}", prefix.toLowerCase());
  const planUrl = `${input.origin}/#page=${input.pageId}`;
  return [
    `# Automated tests for a Flowplan test plan – ${f.label} on ${input.ci === "github" ? "GitHub Actions" : "Azure Pipelines"}`,
    "",
    `Test plan: ${planUrl} (page ID \`${input.pageId}\`). Its case IDs look like \`${prefix}-12\`.`,
    "The tests live in the team's repository and run in its pipeline; Flowplan only receives the results. Each automated test names the case it checks, and the pipeline's last step sends the JUnit report.",
    "",
    "## 1. Write the report",
    fill(f.setup),
    "",
    "## 2. Name the case in each test",
    `A test reaches a case when its name (or a tag/property) contains the case ID \`${prefix}-<number>\`, or when the case's Automation ID is the test's full name (\`file › name\`). Other prefixes are ignored.`,
    fill(f.naming),
    "",
    "## 3. Check the link before the pipeline exists",
    `Run \`${f.run}\` locally, then pass the report's text to the MCP tool \`check_test_link\` with pageId \`${input.pageId}\`. It answers which test reaches which case, the tests that reach none, and the Automated cases no test covers – and records nothing.`,
    "",
    "## 4. Send the results from the pipeline",
    fill(ciStep(input.ci, f.run, input.origin, input.pageId)),
    "",
    "## 5. The token",
    `Ask the person to create a token in Flowplan: Settings → API → permissions **Send test results only (CI)**, test plan \`${input.planTitle || input.pageId}\`. It can do nothing but send results to this plan. Store it only as the CI secret \`FLOWPLAN_TEST_TOKEN\` – never in the repository, a file or a commit message, and do not ask for it in the chat.`,
    "",
    "## 6. Mark the cases",
    "For each case that now has a test, set Automation to Automated (or Both, when people still test it by hand too), and set Automation ID to the test's full name when the name does not carry the case ID. A person with edit rights can do it, or an agent with a write token (update_record).",
    "",
    "## Cases marked Automated or Both without a reported test",
    input.missingCount ? input.missing : "None – every automated case has reported at least once, or none is marked Automated yet.",
    "",
    "## How results arrive",
    "Without `run` every report starts a new run marked CI; with `run=<id>` (a run started in Flowplan, e.g. by Run automated tests) the results go into that run. A run the report starts, or one started by Run automated tests, is completed once the results are in; a run a person started stays open. Send `complete=false` to keep a run open for more reports (e.g. sharded jobs) and `complete=true` with the last one. Failures keep their message as actual output and the job link as defect link; a test that failed and then passed counts as passed and is marked flaky. Reports of up to 10 MB and 5,000 tests; 30 imports a minute per token.",
  ].join("\n");
}
