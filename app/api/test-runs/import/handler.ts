// POST /api/test-runs/import?page=<test plan>[&run=<open run>][&name=…&build=…
// &env=…&job=<pipeline job URL>&pipeline=<name>][&complete=true|false][&dryRun=true]
// (openspec test-plans-automation, lib/test-import.ts): a pipeline sends
// its JUnit XML or JSON report as the body. Only a Test results token for
// this plan counts (lib/test-result-tokens.ts) – never a session cookie or
// a sign-in proxy's headers – so the address can be reached outside a login
// wall on its own. At most 10 MB, 30 imports a minute per token.
import { serverError } from "@/lib/request-context";
import { z } from "zod";
import { HttpError, refuseWhileReadOnly } from "@/lib/auth";
import { transaction } from "@/lib/db";
import { allow } from "@/lib/action-limits";
import { requireModule } from "@/lib/instance-modules";
import { identityFromTestResultToken } from "@/lib/test-result-tokens";
import { parseReport } from "@/lib/test-import";
import { importResults, NothingMatched } from "@/lib/test-runs";
import { localeOfRequest, withRequestLocale } from "@/lib/content-locale";
import { localizedMessage } from "@/lib/i18n-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const MAX_REPORT_BYTES = 10 * 1024 * 1024;
const PER_MINUTE = 30;

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers } });
}

export const POST = withRequestLocale(async (req: Request) => {
  try {
    const url = new URL(req.url);
    const page = z.string().uuid().parse(url.searchParams.get("page"));
    await requireModule("testplans");
    const { tokenId } = await transaction(async () => await identityFromTestResultToken(req.headers.get("authorization"), page));
    if (!allow(`test-import:${tokenId}`, PER_MINUTE, 60_000)) return answer(429, { error: localizedMessage("Zu viele Importe in kurzer Zeit. Bitte später erneut versuchen.", localeOfRequest(req)) }, { "Retry-After": "60" });
    await refuseWhileReadOnly(req);
    if (Number(req.headers.get("content-length") || 0) > MAX_REPORT_BYTES) throw new HttpError(413, "Der Testbericht ist zu groß (höchstens 10 MB).");
    const body = await req.text();
    if (Buffer.byteLength(body) > MAX_REPORT_BYTES) throw new HttpError(413, "Der Testbericht ist zu groß (höchstens 10 MB).");
    const tests = parseReport(body, req.headers.get("content-type") || "");
    const q = (name: string) => url.searchParams.get(name) ?? undefined;
    const result = await transaction(async () => {
      // Checked again inside the transaction: edit access, the plan in place.
      const { user, page: plan } = await identityFromTestResultToken(req.headers.get("authorization"), page);
      return await importResults(user, plan, tests, {
        runId: q("run"),
        name: q("name"),
        build: q("build"),
        env: q("env"),
        job: q("job"),
        pipeline: q("pipeline"),
        dryRun: q("dryRun") === "true" || q("dryRun") === "1",
        complete: q("complete") === undefined ? undefined : q("complete") === "true" || q("complete") === "1",
      });
    });
    return answer(200, result);
  } catch (e) {
    const locale = localeOfRequest(req);
    if (e instanceof NothingMatched) return answer(400, { error: localizedMessage(e.message, locale), tests: e.names });
    if (e instanceof z.ZodError) return answer(400, { error: localizedMessage("Ungültige Eingabe.", locale) });
    if (!(e instanceof HttpError)) console.error(e);
    const message = e instanceof HttpError ? e.message : "Die Anfrage konnte nicht verarbeitet werden.";
    return answer(e instanceof HttpError ? e.status : serverError(e), { error: localizedMessage(message, locale) });
  }
});
