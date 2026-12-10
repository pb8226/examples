import { requireIdentity } from "../../../../cursor/identity.js";
import { BANKS } from "../../../../shared/banks";
import { sql } from "../../../../shared/db";
import { jsonError, rejectCrossSite } from "../../../../shared/guard";
import { accountMasks, plaidConfig, PlaidError, syncTransactions } from "../../../../shared/plaid";

export const dynamic = "force-dynamic";

type ConnectionRow = { institution_id: string; access_token: string; cursor: string };

export async function POST(request: Request) {
  const blocked = rejectCrossSite(request);
  if (blocked) return blocked;
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  const config = plaidConfig();
  if (!config) return jsonError(503, "not-configured");

  const connections = await sql<ConnectionRow>(
    `select institution_id, access_token, cursor
     from bank_connections
     where owner = $1 and stage = $2
     limit 2`,
    [identity.sub, identity.stage],
  );

  let imported = 0;
  try {
    for (const connection of connections) {
      const bank = Object.entries(BANKS).find(([, spec]) => spec.id === connection.institution_id)?.[0];
      if (bank !== "chase" && bank !== "capitalone") continue;
      const masks = await accountMasks(config, connection.access_token, bank);
      const synced = await syncTransactions(config, connection.access_token, connection.cursor, masks);
      for (const transaction of synced.transactions) {
        if (transaction.removed) {
          await sql(
            `delete from bank_transactions
             where owner = $1 and stage = $2 and transaction_id = $3`,
            [identity.sub, identity.stage, transaction.transactionId],
          );
          continue;
        }
        await sql(
          `insert into bank_transactions
             (owner, stage, institution_id, transaction_id, account_mask, amount_cents, name, spent_on)
           values ($1, $2, $3, $4, $5, $6, $7, $8::date)
           on conflict (owner, stage, transaction_id) do update set
             account_mask = excluded.account_mask,
             amount_cents = excluded.amount_cents,
             name = excluded.name,
             spent_on = excluded.spent_on`,
          [
            identity.sub,
            identity.stage,
            connection.institution_id,
            transaction.transactionId,
            transaction.accountMask,
            transaction.amountCents,
            transaction.name,
            transaction.spentOn,
          ],
        );
        imported += 1;
      }
      await sql(
        `update bank_connections set cursor = $1 where owner = $2 and stage = $3 and institution_id = $4`,
        [synced.cursor, identity.sub, identity.stage, connection.institution_id],
      );
    }
  } catch (error) {
    if (error instanceof PlaidError) return jsonError(502, "unavailable");
    return jsonError(500, "save-failed");
  }

  return Response.json({ imported }, { headers: { "cache-control": "private, no-store" } });
}
