// Test reports from a pipeline (openspec test-plans-automation, design §3):
// JUnit XML – written by Playwright, Jest (jest-junit), pytest, Maven
// Surefire, Cypress, .NET loggers and most other tools – or a small JSON
// list, read into one list of tests, independent of the format. The
// matching to test cases is lib/test-match.ts, the recording
// lib/test-runs.ts (importResults).
//
// Safety: XML is read without a document type – a report with <!DOCTYPE or
// <!ENTITY is refused, so no entity is ever expanded or fetched – and at
// most MAX_TESTS tests. The size of the body is capped by the route.
//
// Retries: several <testcase> elements with the same class and name are
// attempts, the last one counts; Surefire's <flakyFailure>/<flakyError>,
// <rerunFailure>/<rerunError> and pytest-rerunfailures' <rerun> are earlier
// failed attempts inside one <testcase>. A test that failed and then
// passed is Passed and flaky.
import { Parser } from "htmlparser2";
import { z } from "zod";
import { HttpError } from "./auth";

export const MAX_TESTS = 5000;
const MAX_TEXT = 10_000;

export type ImportedStatus = "passed" | "failed" | "skipped";
export type ImportedTest = {
  // The full name: "classname › name" (or the JSON name).
  name: string;
  status: ImportedStatus;
  message: string;
  details: string;
  tags: string[];
  attempts: number;
  flaky: boolean;
};

const clip = (text: string, max = MAX_TEXT) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
// Properties that carry tags or case IDs (Playwright annotations, pytest
// markers, NUnit categories …).
const TAG_PROPERTY = /^(tags?|categor(y|ies)|case|test-?case|test-?id|id|requirement|annotations?|testrail_case_field)$/i;
const RETRY = new Set(["flakyfailure", "flakyerror", "rerunfailure", "rerunerror", "rerun"]);

type Attempt = { name: string; status: ImportedStatus; message: string; details: string; tags: string[]; retries: number };

export function parseJUnit(xml: string): ImportedTest[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new HttpError(400, "Der Testbericht darf keine DOCTYPE- oder ENTITY-Angaben enthalten.");
  const attempts: Attempt[] = [];
  let current: (Attempt & { classname: string; title: string }) | null = null;
  // Text inside <failure>/<error>/<skipped>; null outside them.
  let collecting: string | null = null;
  let collectingKind = "";
  let sawRoot = false;
  const parser = new Parser(
    {
      onopentag(rawName, attrs) {
        const name = rawName.toLowerCase();
        if (name === "testsuites" || name === "testsuite") sawRoot = true;
        if (name === "testcase") {
          sawRoot = true;
          const classname = (attrs.classname || attrs.class || "").trim();
          const title = (attrs.name || "").trim();
          current = { classname, title, name: classname && title ? `${classname} › ${title}` : title || classname, status: "passed", message: "", details: "", tags: [], retries: 0 };
          if (attrs.tags) current.tags.push(...attrs.tags.split(/[\s,]+/).filter(Boolean));
          return;
        }
        if (!current) return;
        if (name === "failure" || name === "error") {
          current.status = "failed";
          if (!current.message) current.message = clip(tidy(attrs.message || attrs.type || ""), 2000);
          collecting = "";
          collectingKind = "failure";
        } else if (name === "skipped") {
          if (current.status !== "failed") current.status = "skipped";
          if (!current.message && attrs.message) current.message = clip(tidy(attrs.message), 2000);
        } else if (RETRY.has(name)) {
          current.retries++;
          collecting = "";
          collectingKind = "retry";
        } else if (name === "property" && attrs.name && TAG_PROPERTY.test(attrs.name) && attrs.value) {
          current.tags.push(...attrs.value.split(/[\s,]+/).filter(Boolean));
        }
      },
      ontext(text) {
        if (collecting !== null && collecting.length < MAX_TEXT) collecting += text;
      },
      onclosetag(rawName) {
        const name = rawName.toLowerCase();
        if (!current) return;
        if ((name === "failure" || name === "error") && collectingKind === "failure") {
          if (!current.details) current.details = clip((collecting || "").trim());
          collecting = null;
        } else if (RETRY.has(name)) {
          collecting = null;
        } else if (name === "testcase") {
          const { classname: _c, title: _t, ...attempt } = current;
          if (attempt.name) attempts.push(attempt);
          current = null;
          if (attempts.length > MAX_TESTS * 4) throw new HttpError(400, `Ein Testbericht kann höchstens ${MAX_TESTS.toLocaleString("de-DE")} Tests enthalten.`);
        }
      },
    },
    { xmlMode: true, recognizeCDATA: true, decodeEntities: true },
  );
  parser.write(xml);
  parser.end();
  if (!sawRoot) throw new HttpError(400, "Das ist kein JUnit-XML-Testbericht.");
  return collapse(attempts);
}

const jsonSchema = z.object({
  tests: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(1000),
        status: z.enum(["passed", "failed", "skipped"]),
        message: z.string().max(MAX_TEXT).optional(),
        details: z.string().max(100_000).optional(),
        tags: z.array(z.string().max(200)).max(50).optional(),
        attempts: z.number().int().min(1).max(100).optional(),
      }),
    )
    .max(MAX_TESTS * 4),
});

export function parseJsonReport(raw: unknown): ImportedTest[] {
  const parsed = jsonSchema.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, "Der JSON-Testbericht hat nicht das erwartete Format.");
  return collapse(
    parsed.data.tests.map((t) => ({
      name: t.name,
      status: t.status,
      message: clip(tidy(t.message || ""), 2000),
      details: clip(t.details || ""),
      tags: t.tags || [],
      retries: Math.max(0, (t.attempts || 1) - 1),
    })),
  );
}

// One test per name: the last attempt decides; failed before and passed
// now is flaky.
function collapse(attempts: Attempt[]): ImportedTest[] {
  const byName = new Map<string, Attempt[]>();
  for (const a of attempts) byName.set(a.name, [...(byName.get(a.name) || []), a]);
  if (byName.size > MAX_TESTS) throw new HttpError(400, `Ein Testbericht kann höchstens ${MAX_TESTS.toLocaleString("de-DE")} Tests enthalten.`);
  return [...byName].map(([name, list]) => {
    const last = list[list.length - 1];
    const retries = list.reduce((n, a) => n + a.retries, 0);
    const attempts = list.length + retries;
    const failedBefore = list.slice(0, -1).some((a) => a.status === "failed") || retries > 0;
    return {
      name,
      status: last.status,
      message: last.message,
      details: last.details,
      tags: [...new Set(list.flatMap((a) => a.tags))],
      attempts,
      flaky: last.status === "passed" && failedBefore,
    };
  });
}

// A report body: JSON when it looks like it (or the type says so), else XML.
export function parseReport(body: string, contentType = ""): ImportedTest[] {
  const text = body.replace(/^﻿/, "");
  const json = /json/i.test(contentType) || /^\s*[[{]/.test(text);
  if (json) {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new HttpError(400, "Der JSON-Testbericht hat nicht das erwartete Format.");
    }
    return parseJsonReport(Array.isArray(raw) ? { tests: raw } : raw);
  }
  return parseJUnit(text);
}
