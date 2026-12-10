export const BANKS = {
  chase: {
    id: "ins_56",
    name: "Chase",
    label: "Chase checking",
    accountType: "depository",
    accountSubtype: "checking",
  },
  capitalone: {
    id: "ins_128026",
    name: "Capital One",
    label: "Capital One Venture X",
    accountType: "credit",
    accountSubtype: "credit card",
  },
} as const;

export type BankKey = keyof typeof BANKS;

const PUBLIC_TOKEN = /^public-[A-Za-z0-9-]{8,180}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const SKIP_DETAILED = new Set(["LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"]);

export function parseBank(value: unknown): BankKey | null {
  if (value === "chase" || value === "capitalone") return value;
  return null;
}

export function parsePublicToken(value: unknown): string | null {
  if (typeof value !== "string" || !PUBLIC_TOKEN.test(value)) return null;
  return value;
}

export function spendCents(amount: unknown, detailed: unknown, pending: unknown): number | null {
  if (pending === true) return null;
  if (typeof detailed === "string" && SKIP_DETAILED.has(detailed)) return null;
  if (typeof amount !== "number" || !Number.isFinite(amount)) return null;
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 100_000_000) return null;
  return cents;
}

export function cleanName(value: unknown): string {
  if (typeof value !== "string") return "Transaction";
  const name = value.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (name === "") return "Transaction";
  return name.slice(0, 160);
}

export function cleanDay(value: unknown): string | null {
  if (typeof value !== "string" || !DAY.test(value)) return null;
  return value;
}

export function cleanMask(value: unknown): string {
  if (typeof value !== "string") return "";
  const digits = value.replace(/\D/g, "");
  return digits.slice(-4);
}

export function accountFilter(bank: BankKey): Record<string, unknown> {
  const spec = BANKS[bank];
  return { [spec.accountType]: { account_subtypes: [spec.accountSubtype] } };
}

export function sampleBanks(month: string) {
  return {
    configured: false,
    sample: true,
    connections: [
      { institutionId: BANKS.chase.id, institutionName: "Chase", label: "Checking" },
      { institutionId: BANKS.capitalone.id, institutionName: "Capital One", label: "Venture X" },
    ],
    totalCents: 8640,
    transactions: [
      {
        id: "sample-chase",
        name: "Market",
        amountCents: 6420,
        spentOn: `${month}-03`,
        institutionName: "Chase",
        accountMask: "0000",
      },
      {
        id: "sample-venture",
        name: "Hotel",
        amountCents: 2220,
        spentOn: `${month}-08`,
        institutionName: "Capital One",
        accountMask: "0000",
      },
    ],
  };
}
