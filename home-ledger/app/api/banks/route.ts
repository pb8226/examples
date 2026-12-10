import { requireIdentity } from "../../../cursor/identity.js";
import { BANKS, sampleBanks } from "../../../shared/banks";
import { sql } from "../../../shared/db";
import { jsonError } from "../../../shared/guard";
import { currentMonth, parseMonth } from "../../../shared/ledger";
import { plaidConfig } from "../../../shared/plaid";

export const dynamic = "force-dynamic";

type ConnectionRow = { institution_id: string; institution_name: string };
type TransactionRow = {
  id: number | string;
  institution_id: string;
  account_mask: string;
  amount_cents: number;
  name: string;
  spent_on: Date | string;
};

function dayOf(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function institutionName(id: string, fallback: string): string {
  return Object.values(BANKS).find((bank) => bank.id === id)?.name ?? fallback;
}

export async function GET(request: Request) {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;

  const month = parseMonth(new URL(request.url).searchParams.get("month"), currentMonth());
  if (!month) return jsonError(400, "bad-month");
  if (!plaidConfig()) return Response.json(sampleBanks(month), { headers: { "cache-control": "private, no-store" } });

  const connections = await sql<ConnectionRow>(
    `select institution_id, institution_name
     from bank_connections
     where owner = $1 and stage = $2
     order by institution_name`,
    [identity.sub, identity.stage],
  );
  const rows = await sql<TransactionRow>(
    `select id, institution_id, account_mask, amount_cents, name, spent_on
     from bank_transactions
     where owner = $1 and stage = $2
       and spent_on >= $3::date
       and spent_on < ($3::date + interval '1 month')
     order by spent_on desc, id desc
     limit 200`,
    [identity.sub, identity.stage, `${month}-01`],
  );
  const transactions = rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    amountCents: Number(row.amount_cents),
    spentOn: dayOf(row.spent_on),
    institutionName: institutionName(row.institution_id, "Bank"),
    accountMask: row.account_mask,
  }));

  return Response.json(
    {
      configured: true,
      sample: false,
      connections: connections.map((connection) => ({
        institutionId: connection.institution_id,
        institutionName: institutionName(connection.institution_id, connection.institution_name),
        label: Object.values(BANKS).find((bank) => bank.id === connection.institution_id)?.label ?? "Account",
      })),
      totalCents: transactions.reduce((sum, transaction) => sum + transaction.amountCents, 0),
      transactions,
    },
    { headers: { "cache-control": "private, no-store" } },
  );
}
