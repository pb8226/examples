import { requireIdentity } from "../../../../cursor/identity.js";
import { parseBank } from "../../../../shared/banks";
import { jsonError, readJson, rejectCrossSite } from "../../../../shared/guard";
import { createLinkToken, httpsOrigin, plaidConfig, PlaidError } from "../../../../shared/plaid";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const blocked = rejectCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const config = plaidConfig();
  if (!config) return jsonError(503, "not-configured");
  const bank = parseBank(body && typeof body === "object" ? (body as { bank?: unknown }).bank : null);
  if (!bank) return jsonError(400, "bad-bank");

  try {
    const linkToken = await createLinkToken(config, bank, `${identity.sub}:${identity.stage}`, httpsOrigin(request));
    return Response.json({ linkToken }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    const code = error instanceof PlaidError ? error.code : "UNAVAILABLE";
    return jsonError(502, code === "INVALID_FIELD" ? "redirect" : "unavailable");
  }
}
