import { requireIdentity } from "../../../cursor/identity.js";
import { sql } from "../../../shared/db";
import { jsonError, rejectCrossSite } from "../../../shared/guard";
import {
  currentMonth,
  parseAmountCents,
  parseCategory,
  parseDay,
  parseMonth,
  parseNote,
} from "../../../shared/ledger";

export const dynamic = "force-dynamic";

type ExpenseRow = {
  id: number | string;
  amount_cents: number;
  category: string;
  note: string;
  spent_on: Date | string;
};

function dayOf(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

async function viewer(request: Request) {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) return identity;
  return identity;
}

export async function GET(request: Request) {
  const identity = await viewer(request);
  if (identity instanceof Response) return identity;

  const month = parseMonth(new URL(request.url).searchParams.get("month"), currentMonth());
  if (!month) return jsonError(400, "bad-month");

  const rows = await sql<ExpenseRow>(
    `select id, amount_cents, category, note, spent_on
     from expenses
     where owner = $1 and stage = $2
       and spent_on >= $3::date
       and spent_on < ($3::date + interval '1 month')
     order by spent_on desc, id desc`,
    [identity.sub, identity.stage, `${month}-01`],
  );

  const expenses = rows.map((row) => ({
    id: Number(row.id),
    amountCents: Number(row.amount_cents),
    category: row.category,
    note: row.note,
    spentOn: dayOf(row.spent_on),
  }));
  const totalCents = expenses.reduce((sum, expense) => sum + expense.amountCents, 0);

  return Response.json(
    {
      name: identity.name,
      month,
      totalCents,
      expenses,
    },
    { headers: { "cache-control": "private, no-store" } },
  );
}

export async function POST(request: Request) {
  const blocked = rejectCrossSite(request);
  if (blocked) return blocked;
  const identity = await viewer(request);
  if (identity instanceof Response) return identity;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "bad-json");
  }
  if (!body || typeof body !== "object") return jsonError(400, "bad-json");
  const record = body as Record<string, unknown>;
  const amountCents = parseAmountCents(record.amount);
  const category = parseCategory(record.category);
  const note = parseNote(record.note);
  const spentOn = parseDay(record.spentOn);
  if (amountCents == null || !category || note == null || !spentOn) {
    return jsonError(400, "bad-expense");
  }

  const rows = await sql<{ id: number | string }>(
    `insert into expenses (owner, stage, amount_cents, category, note, spent_on)
     values ($1, $2, $3, $4, $5, $6::date)
     returning id`,
    [identity.sub, identity.stage, amountCents, category, note, spentOn],
  );

  return Response.json(
    { id: Number(rows[0]?.id) },
    { status: 201, headers: { "cache-control": "private, no-store" } },
  );
}

export async function DELETE(request: Request) {
  const blocked = rejectCrossSite(request);
  if (blocked) return blocked;
  const identity = await viewer(request);
  if (identity instanceof Response) return identity;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "bad-json");
  }
  const id = body && typeof body === "object" ? Number((body as { id?: unknown }).id) : NaN;
  if (!Number.isInteger(id) || id <= 0) return jsonError(400, "bad-id");

  const rows = await sql<{ id: number | string }>(
    "delete from expenses where id = $1 and owner = $2 and stage = $3 returning id",
    [id, identity.sub, identity.stage],
  );
  if (rows.length === 0) return jsonError(404, "not-found");
  return new Response(null, { status: 204, headers: { "cache-control": "private, no-store" } });
}
