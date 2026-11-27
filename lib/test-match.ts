// Matching tests of a report to the cases of a test plan (openspec
// test-plans-automation, design §1):
// 1. a case whose Automation ID is the test's full name ("file › name"),
//    or just its name;
// 2. else the first case ID of this plan's prefix in the test's name or
//    tags – TC-12, @TC-12, TC_12 or tc_12 (Python test names), not part of
//    a longer word, so another prefix (JIRA-12, TC2-5 for TC) never counts.
// Several tests on one case make one result: a failure wins over a pass,
// a pass over a skip. Pure: the cases come from the caller.
import type { ImportedStatus, ImportedTest } from "./test-import";

export type MatchCase = { rowId: string; number: number | null; automationId: string };
export type CaseResult = {
  rowId: string;
  status: ImportedStatus;
  message: string;
  details: string;
  // The tests that reported on the case.
  tests: string[];
  attempts: number;
  flaky: boolean;
};

const norm = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const RANK: Record<ImportedStatus, number> = { failed: 3, passed: 2, skipped: 1 };

export function matchTests(tests: ImportedTest[], cases: MatchCase[], prefix: string | null | undefined) {
  const byAutomationId = new Map<string, string>();
  for (const c of cases) if (c.automationId.trim()) byAutomationId.set(norm(c.automationId), c.rowId);
  const byNumber = new Map<number, string>();
  for (const c of cases) if (c.number) byNumber.set(c.number, c.rowId);
  const ref = prefix ? new RegExp(`(?<![A-Za-z0-9])${escape(prefix)}[-_](\\d{1,7})(?![0-9])`, "gi") : null;

  const caseOf = (t: ImportedTest) => {
    const short = t.name.includes(" › ") ? t.name.slice(t.name.lastIndexOf(" › ") + 3) : t.name;
    const direct = byAutomationId.get(norm(t.name)) || byAutomationId.get(norm(short));
    if (direct) return direct;
    if (!ref) return null;
    for (const text of [t.name, ...t.tags])
      for (const m of text.matchAll(ref)) {
        const row = byNumber.get(Number(m[1]));
        if (row) return row;
      }
    return null;
  };

  const results = new Map<string, CaseResult>();
  const unmatched: string[] = [];
  for (const t of tests) {
    const rowId = caseOf(t);
    if (!rowId) {
      unmatched.push(t.name);
      continue;
    }
    const before = results.get(rowId);
    if (!before) {
      results.set(rowId, { rowId, status: t.status, message: t.message, details: t.details, tests: [t.name], attempts: t.attempts, flaky: t.flaky });
      continue;
    }
    before.tests.push(t.name);
    before.attempts = Math.max(before.attempts, t.attempts);
    before.flaky ||= t.flaky;
    if (RANK[t.status] > RANK[before.status]) {
      before.status = t.status;
      before.message = t.message;
      before.details = t.details;
    }
  }
  // Which of several tests failed, in front of the details.
  for (const r of results.values())
    if (r.status === "failed" && r.tests.length > 1) {
      const failing = tests.filter((t) => t.status === "failed" && r.tests.includes(t.name)).map((t) => t.name);
      r.details = `${failing.map((n) => `✗ ${n}`).join("\n")}\n\n${r.details}`.slice(0, 10_000);
    }
  return { results: [...results.values()], unmatched };
}
