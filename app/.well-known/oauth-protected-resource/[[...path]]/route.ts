import { mcpOAuthConfig, protectedResourceMetadata } from "@/lib/mcp-oauth";

// Protected resource metadata for MCP clients (RFC 9728, lib/mcp-oauth.ts):
// at /.well-known/oauth-protected-resource and, with the resource's path
// appended, /.well-known/oauth-protected-resource/api/mcp. Public: it only
// names the identity provider. 404 while MCP sign-in is off.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const config = mcpOAuthConfig();
  if (!config) return Response.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  return Response.json(protectedResourceMetadata(config), {
    headers: {
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
