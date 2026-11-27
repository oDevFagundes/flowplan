// Reading test reports (openspec test-plans-automation, lib/test-import.ts):
// JUnit XML as Playwright, jest-junit, pytest and Maven Surefire write it,
// and the JSON list; retries, flaky tests, limits and unsafe XML.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseJUnit, parseJsonReport, parseReport, MAX_TESTS, type ImportedTest } from "../lib/test-import";
import { matchTests } from "../lib/test-match";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", "junit", name), "utf8");
const byName = <T extends { name: string }>(list: T[]): Record<string, T> => Object.fromEntries(list.map((t) => [t.name, t]));

test("Playwright: passed, failed with message and details, skipped, tags from properties", () => {
  const tests = byName(parseJUnit(fixture("playwright.xml")));
  assert.deepEqual(Object.keys(tests), [
    "complaints.spec.ts › TC-1 registers a complaint",
    "complaints.spec.ts › TC-2 rejects a complaint without a batch number",
    "complaints.spec.ts › closes a complaint",
    "complaints.spec.ts › exports the report",
  ]);
  assert.equal(tests["complaints.spec.ts › TC-1 registers a complaint"].status, "passed");
  const failed = tests["complaints.spec.ts › TC-2 rejects a complaint without a batch number"];
  assert.equal(failed.status, "failed");
  assert.equal(failed.message, "complaints.spec.ts:18:5 TC-2 rejects a complaint without a batch number");
  assert.match(failed.details, /Expected: 400\s+Received: 500 & <html>/);
  assert.deepEqual(tests["complaints.spec.ts › closes a complaint"].tags, ["@TC-3", "@smoke"]);
  assert.equal(tests["complaints.spec.ts › exports the report"].status, "skipped");
  for (const t of Object.values(tests)) assert.equal(t.attempts, 1);
});

test("jest-junit: the class repeats the describe blocks; entities decoded", () => {
  const tests = parseJUnit(fixture("jest.xml"));
  assert.equal(tests.length, 2);
  assert.equal(tests[0].name, "Complaints API TC-4 stores the customer › Complaints API TC-4 stores the customer");
  assert.equal(tests[1].status, "failed");
  assert.match(tests[1].details, /at Object\.<anonymous> \(complaints\.test\.js:12:20\)/);
  assert.equal(tests[1].message, "");
});

test("pytest: a rerun before a pass is flaky, an error is a failure, a property carries the case ID", () => {
  const tests = byName(parseJUnit(fixture("pytest.xml")));
  const reopen = tests["tests.test_complaints › test_reopen"];
  assert.equal(reopen.status, "passed");
  assert.equal(reopen.flaky, true);
  assert.equal(reopen.attempts, 2);
  assert.deepEqual(reopen.tags, ["TC-5"]);
  const escalates = tests["tests.test_complaints › test_tc_6_escalates"];
  assert.equal(escalates.status, "failed");
  assert.equal(escalates.message, `failed on setup with "fixture 'db' not found"`);
  assert.equal(tests["tests.test_complaints › test_TC-7_archives"].status, "passed");
});

test("Surefire: flakyFailure makes a pass flaky; a repeated test case is an attempt and the last one counts; suite properties stay out", () => {
  const tests = byName(parseJUnit(fixture("surefire.xml")));
  const flaky = tests["com.example.ComplaintTest › tc8AssignsHandler"];
  assert.equal(flaky.status, "passed");
  assert.equal(flaky.flaky, true);
  assert.deepEqual(flaky.tags, []);
  const repeated = tests["com.example.ComplaintTest › assignsQueue"];
  assert.equal(repeated.status, "failed");
  assert.equal(repeated.attempts, 2);
  assert.equal(repeated.flaky, false);
  assert.equal(repeated.message, "queue empty");
});

test("the JSON list: statuses, attempts, flaky, and a plain array", () => {
  const tests = parseJsonReport({
    tests: [
      { name: "TC-1 opens", status: "passed" },
      { name: "TC-2 saves", status: "passed", attempts: 3 },
      { name: "TC-3 deletes", status: "failed", message: "boom", details: "stack" },
    ],
  });
  assert.deepEqual(
    tests.map((t) => [t.name, t.status, t.attempts, t.flaky]),
    [
      ["TC-1 opens", "passed", 1, false],
      ["TC-2 saves", "passed", 3, true],
      ["TC-3 deletes", "failed", 1, false],
    ],
  );
  assert.equal(parseReport(JSON.stringify([{ name: "TC-9 plain", status: "skipped" }])).length, 1);
  assert.throws(() => parseJsonReport({ tests: [{ name: "x", status: "green" }] }), (e: any) => e.status === 400);
});

test("refused: a DOCTYPE or ENTITY, something that is no report, and more than 5,000 tests", () => {
  const evil = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><testsuite><testcase name="&x;"/></testsuite>`;
  assert.throws(() => parseReport(evil), (e: any) => e.status === 400 && /DOCTYPE/.test(e.message));
  assert.throws(() => parseReport(`<html><body>Not a report</body></html>`), (e: any) => e.status === 400);
  assert.throws(() => parseReport(`{"not":"tests"}`), (e: any) => e.status === 400);
  const many = `<testsuite>${Array.from({ length: MAX_TESTS + 1 }, (_, i) => `<testcase classname="c" name="t${i}"/>`).join("")}</testsuite>`;
  assert.throws(() => parseReport(many), (e: any) => e.status === 400 && /5\.000/.test(e.message));
  const enough = `<testsuite>${Array.from({ length: MAX_TESTS }, (_, i) => `<testcase classname="c" name="t${i}"/>`).join("")}</testsuite>`;
  assert.equal(parseReport(enough).length, MAX_TESTS);
});

const t = (name: string, status: ImportedTest["status"] = "passed", extra: Partial<ImportedTest> = {}): ImportedTest => ({ name, status, message: "", details: "", tags: [], attempts: 1, flaky: false, ...extra });
const cases = [
  { rowId: "r12", number: 12, automationId: "" },
  { rowId: "r30", number: 30, automationId: "complaints.spec.ts  ›  closes a complaint" },
  { rowId: "r7", number: 7, automationId: "" },
];

test("matching: case ID in the name or tags, Automation ID first, Python names, other prefixes ignored", () => {
  const { results, unmatched } = matchTests(
    [
      t("complaints.spec.ts › TC-12 rejects a complaint without a batch number"),
      t("complaints.spec.ts › closes a complaint", "failed", { message: "boom" }),
      t("tests.test_complaints › test_tc_7_archives", "skipped"),
      t("other.spec.ts › smoke", "passed", { tags: ["@smoke", "@TC-30"] }),
      t("jira.spec.ts › JIRA-12 and TC2-12 are not ours"),
      t("deleted.spec.ts › TC-99 was deleted"),
    ],
    cases,
    "TC",
  );
  const by = Object.fromEntries(results.map((r) => [r.rowId, r]));
  assert.equal(by.r12.status, "passed");
  // Automation ID (whitespace and case aside) – and the tagged test on the same case.
  assert.deepEqual(by.r30.tests, ["complaints.spec.ts › closes a complaint", "other.spec.ts › smoke"]);
  assert.equal(by.r30.status, "failed");
  assert.equal(by.r30.message, "boom");
  assert.match(by.r30.details, /^✗ complaints\.spec\.ts › closes a complaint/);
  assert.equal(by.r7.status, "skipped");
  assert.deepEqual(unmatched, ["jira.spec.ts › JIRA-12 and TC2-12 are not ours", "deleted.spec.ts › TC-99 was deleted"]);
});

test("matching: a pass wins over a skip, flaky and attempts carry over; no prefix means Automation ID only", () => {
  const { results } = matchTests([t("a › TC-12 one", "skipped"), t("b › TC-12 two", "passed", { flaky: true, attempts: 2 })], cases, "TC");
  assert.deepEqual([results[0].status, results[0].flaky, results[0].attempts], ["passed", true, 2]);
  const plain = matchTests([t("a › TC-12 one"), t("complaints.spec.ts › closes a complaint")], cases, null);
  assert.deepEqual(plain.results.map((r) => r.rowId), ["r30"]);
  assert.deepEqual(plain.unmatched, ["a › TC-12 one"]);
  // The fixture reports with a plan of TC-1 … TC-8.
  const plan = Array.from({ length: 8 }, (_, i) => ({ rowId: `c${i + 1}`, number: i + 1, automationId: "" }));
  const pw = matchTests(parseReport(fixture("playwright.xml")), plan, "TC");
  assert.deepEqual(pw.results.map((r) => [r.rowId, r.status]), [["c1", "passed"], ["c2", "failed"], ["c3", "passed"]]);
  assert.deepEqual(pw.unmatched, ["complaints.spec.ts › exports the report"]);
  const py = matchTests(parseReport(fixture("pytest.xml")), plan, "TC");
  assert.deepEqual(py.results.map((r) => [r.rowId, r.status, r.flaky]), [["c5", "passed", true], ["c6", "failed", false], ["c7", "passed", false]]);
});
