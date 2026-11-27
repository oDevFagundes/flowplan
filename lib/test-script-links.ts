// Links from a test case to its test file in the repository (openspec
// test-plans-automation): the path an Automation ID starts with
// ("tests/complaints.spec.ts › closes a complaint"), put into the
// connection's file address (GET /api/test-pipeline `fileUrl`, with
// {path}). Client-safe.
const TEST_FILE =
  /^\s*([\w./-]+\.(?:spec|test|tests|cy|e2e)\.[cm]?[jt]sx?|[\w./-]+_test\.py|[\w./-]*test_[\w.-]+\.py|[\w./-]+Tests?\.(?:cs|java|kt))(?=\s|$|›|:|>)/i;

export function testFilePath(automationId: string): string | null {
  const path = TEST_FILE.exec(automationId)?.[1];
  return path ? path.replace(/^\.?\//, "") : null;
}

export function testFileUrl(fileUrl: string | null | undefined, automationId: string): string | null {
  const path = testFilePath(automationId);
  if (!path || !fileUrl) return null;
  return fileUrl.replace("{path}", path.split("/").map(encodeURIComponent).join("/"));
}
