import { BANKS, type BankKey, accountFilter, cleanDay, cleanMask, cleanName, spendCents } from "./banks";

const HOSTS = {
  sandbox: "https://sandbox.plaid.com",
  production: "https://production.plaid.com",
} as const;

export class PlaidError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "PlaidError";
  }
}

export type PlaidConfig = { clientId: string; secret: string; base: string };

export function plaidConfig(): PlaidConfig | null {
  const clientId = process.env.PLAID_CLIENT_ID?.trim() ?? "";
  const secret = process.env.PLAID_SECRET?.trim() ?? "";
  const env = process.env.PLAID_ENV?.trim() || "sandbox";
  if (clientId === "" || secret === "") return null;
  if (env !== "sandbox" && env !== "production") return null;
  return { clientId, secret, base: HOSTS[env] };
}

export function httpsOrigin(request: Request): string | null {
  const origin = request.headers.get("origin");
  if (!origin || !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) return null;
  return origin;
}

type PlaidFailure = { error_code?: string };

async function plaid<T>(config: PlaidConfig, path: string, body: Record<string, unknown>): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${config.base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: config.clientId, secret: config.secret, ...body }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new PlaidError("UNAVAILABLE");
  }
  let payload: T & PlaidFailure;
  try {
    payload = (await response.json()) as T & PlaidFailure;
  } catch {
    throw new PlaidError("UNAVAILABLE");
  }
  if (!response.ok) {
    const code = typeof payload.error_code === "string" ? payload.error_code : "UNAVAILABLE";
    throw new PlaidError(/^[A-Z0-9_]{1,64}$/.test(code) ? code : "UNAVAILABLE");
  }
  return payload;
}

export async function createLinkToken(
  config: PlaidConfig,
  bank: BankKey,
  clientUserId: string,
  origin: string | null,
): Promise<string> {
  const body: Record<string, unknown> = {
    client_name: "Ledger",
    language: "en",
    country_codes: ["US"],
    user: { client_user_id: clientUserId.slice(0, 128) },
    products: ["transactions"],
    transactions: { days_requested: 90 },
    account_filters: accountFilter(bank),
  };
  if (origin) body.redirect_uri = `${origin}/`;
  const result = await plaid<{ link_token?: string }>(config, "/link/token/create", body);
  if (typeof result.link_token !== "string" || result.link_token === "") {
    throw new PlaidError("UNAVAILABLE");
  }
  return result.link_token;
}

export async function exchangePublicToken(config: PlaidConfig, publicToken: string): Promise<string> {
  const result = await plaid<{ access_token?: string }>(config, "/item/public_token/exchange", {
    public_token: publicToken,
  });
  if (typeof result.access_token !== "string" || result.access_token === "") {
    throw new PlaidError("INVALID_PUBLIC_TOKEN");
  }
  return result.access_token;
}

export async function itemInstitution(config: PlaidConfig, accessToken: string): Promise<{ itemId: string; institutionId: string }> {
  const result = await plaid<{ item?: { item_id?: string; institution_id?: string } }>(config, "/item/get", {
    access_token: accessToken,
  });
  const itemId = result.item?.item_id;
  const institutionId = result.item?.institution_id;
  if (typeof itemId !== "string" || typeof institutionId !== "string") throw new PlaidError("UNAVAILABLE");
  return { itemId, institutionId };
}

export async function removeItem(config: PlaidConfig, accessToken: string): Promise<void> {
  await plaid(config, "/item/remove", { access_token: accessToken });
}

type Account = { account_id?: string; mask?: string | null; subtype?: string | null; type?: string | null };

export async function accountMasks(
  config: PlaidConfig,
  accessToken: string,
  bank: BankKey,
): Promise<Map<string, string>> {
  const result = await plaid<{ accounts?: Account[] }>(config, "/accounts/get", { access_token: accessToken });
  const spec = BANKS[bank];
  const masks = new Map<string, string>();
  for (const account of result.accounts ?? []) {
    if (typeof account.account_id !== "string") continue;
    if (account.type !== spec.accountType || account.subtype !== spec.accountSubtype) continue;
    masks.set(account.account_id, cleanMask(account.mask));
  }
  return masks;
}

export type SyncedTransaction = {
  transactionId: string;
  amountCents: number;
  name: string;
  spentOn: string;
  accountMask: string;
  removed: boolean;
};

type SyncTransaction = {
  transaction_id?: string;
  account_id?: string;
  amount?: number;
  date?: string;
  name?: string;
  merchant_name?: string | null;
  pending?: boolean;
  personal_finance_category?: { detailed?: string };
};

type SyncPage = {
  added?: SyncTransaction[];
  modified?: SyncTransaction[];
  removed?: { transaction_id?: string }[];
  next_cursor?: string;
  has_more?: boolean;
};

export async function syncTransactions(
  config: PlaidConfig,
  accessToken: string,
  cursor: string,
  masks: Map<string, string>,
  attempt = 0,
): Promise<{ transactions: SyncedTransaction[]; cursor: string }> {
  const transactions: SyncedTransaction[] = [];
  let next = cursor;
  const started = cursor;
  for (let page = 0; page < 8 && transactions.length < 500; page += 1) {
    let result: SyncPage;
    try {
      result = await plaid<SyncPage>(config, "/transactions/sync", {
        access_token: accessToken,
        cursor: next === "" ? undefined : next,
        count: 100,
      });
    } catch (error) {
      if (
        error instanceof PlaidError &&
        error.code === "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" &&
        attempt === 0
      ) {
        return syncTransactions(config, accessToken, started, masks, 1);
      }
      throw error;
    }
    for (const row of result.added ?? []) transactions.push(...normalize(row, masks, false));
    for (const row of result.modified ?? []) transactions.push(...normalize(row, masks, false));
    for (const row of result.removed ?? []) {
      if (typeof row.transaction_id === "string") {
        transactions.push({
          transactionId: row.transaction_id,
          amountCents: 0,
          name: "",
          spentOn: "1970-01-01",
          accountMask: "",
          removed: true,
        });
      }
    }
    if (typeof result.next_cursor !== "string") break;
    next = result.next_cursor;
    if (!result.has_more) break;
  }
  return { transactions: transactions.slice(0, 500), cursor: next };
}

function normalize(row: SyncTransaction, masks: Map<string, string>, removed: boolean): SyncedTransaction[] {
  if (typeof row.transaction_id !== "string" || typeof row.account_id !== "string") return [];
  if (!masks.has(row.account_id)) return [];
  const detailed = row.personal_finance_category?.detailed;
  const amountCents = spendCents(row.amount, detailed, row.pending);
  const spentOn = cleanDay(row.date);
  if (amountCents == null || spentOn == null) return [];
  return [
    {
      transactionId: row.transaction_id.slice(0, 200),
      amountCents,
      name: cleanName(row.merchant_name || row.name),
      spentOn,
      accountMask: masks.get(row.account_id) ?? "",
      removed,
    },
  ];
}
