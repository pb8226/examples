import { requireIdentity } from "../../../../cursor/identity.js";
import { BANKS, parseBank, parsePublicToken } from "../../../../shared/banks";
import { sql } from "../../../../shared/db";
import { jsonError, readJson, rejectCrossSite } from "../../../../shared/guard";
import { exchangePublicToken, itemInstitution, plaidConfig, PlaidError, removeItem } from "../../../../shared/plaid";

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
  const record = body && typeof body === "object" ? (body as { bank?: unknown; publicToken?: unknown }) : {};
  const bank = parseBank(record.bank);
  const publicToken = parsePublicToken(record.publicToken);
  if (!bank || !publicToken) return jsonError(400, "bad-link");

  let accessToken = "";
  try {
    accessToken = await exchangePublicToken(config, publicToken);
    const item = await itemInstitution(config, accessToken);
    if (item.institutionId !== BANKS[bank].id) {
      await removeItem(config, accessToken).catch(() => undefined);
      return jsonError(400, "wrong-bank");
    }

    const existing = await sql<{ access_token: string }>(
      `select access_token from bank_connections
       where owner = $1 and stage = $2 and institution_id = $3`,
      [identity.sub, identity.stage, item.institutionId],
    );
    if (existing[0] && existing[0].access_token !== accessToken) {
      await removeItem(config, existing[0].access_token).catch(() => undefined);
    }
    await sql(
      `delete from bank_transactions where owner = $1 and stage = $2 and institution_id = $3`,
      [identity.sub, identity.stage, item.institutionId],
    );
    await sql(
      `insert into bank_connections (owner, stage, institution_id, institution_name, item_id, access_token, cursor)
       values ($1, $2, $3, $4, $5, $6, '')
       on conflict (owner, stage, institution_id) do update set
         institution_name = excluded.institution_name,
         item_id = excluded.item_id,
         access_token = excluded.access_token,
         cursor = ''`,
      [identity.sub, identity.stage, item.institutionId, BANKS[bank].name, item.itemId, accessToken],
    );
    return Response.json({ connected: true }, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (accessToken) await removeItem(config, accessToken).catch(() => undefined);
    if (error instanceof PlaidError) return jsonError(502, "unavailable");
    return jsonError(500, "save-failed");
  }
}
