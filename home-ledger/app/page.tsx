"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { CATEGORIES, currentMonth, money, monthTitle } from "../shared/ledger";

type Expense = {
  id: number;
  amountCents: number;
  category: string;
  note: string;
  spentOn: string;
};

type Ledger = {
  name: string;
  month: string;
  totalCents: number;
  expenses: Expense[];
};

type BankTransaction = {
  id: number | string;
  name: string;
  amountCents: number;
  spentOn: string;
  institutionName: string;
  accountMask: string;
};

type Banks = {
  configured: boolean;
  sample: boolean;
  connections: { institutionId: string; institutionName: string; label: string }[];
  totalCents: number;
  transactions: BankTransaction[];
};

type PlaidGlobal = {
  create: (config: {
    token: string;
    receivedRedirectUri?: string;
    onSuccess: (publicToken: string) => void;
    onExit: () => void;
  }) => { open: () => void };
};

function loadPlaid(): Promise<void> {
  const existing = (window as Window & { Plaid?: PlaidGlobal }).Plaid;
  if (existing) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("plaid"));
    document.head.appendChild(script);
  });
}

function today(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

export default function Page() {
  const month = useMemo(() => currentMonth(), []);
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("Groceries");
  const [note, setNote] = useState("");
  const [spentOn, setSpentOn] = useState(today);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [banks, setBanks] = useState<Banks | null>(null);
  const [linking, setLinking] = useState("");

  async function load() {
    const response = await fetch(`/api/expenses?month=${month}`, { cache: "no-store" });
    if (!response.ok) {
      setError("The ledger could not be opened.");
      return;
    }
    setLedger((await response.json()) as Ledger);
  }

  async function loadBanks() {
    const response = await fetch(`/api/banks?month=${month}`, { cache: "no-store" });
    if (!response.ok) return;
    setBanks((await response.json()) as Banks);
  }

  useEffect(() => {
    void load();
    void loadBanks();
  }, [month]);

  async function openPlaid(bank: "chase" | "capitalone", token: string, redirect?: string) {
    await loadPlaid();
    const plaid = (window as Window & { Plaid?: PlaidGlobal }).Plaid;
    if (!plaid) {
      setError("The bank window could not be opened.");
      return;
    }
    sessionStorage.setItem("ledger-plaid-token", token);
    sessionStorage.setItem("ledger-plaid-bank", bank);
    const handler = plaid.create({
      token,
      receivedRedirectUri: redirect,
      onSuccess: (publicToken) => {
        void (async () => {
          const exchanged = await fetch("/api/banks/exchange", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ bank, publicToken }),
          });
          if (!exchanged.ok) {
            setError(
              exchanged.status === 400
                ? "Choose the matching bank: Chase checking, or the Capital One Venture X card."
                : "The bank connection did not finish.",
            );
            return;
          }
          await fetch("/api/banks/sync", { method: "POST" });
          sessionStorage.removeItem("ledger-plaid-token");
          window.history.replaceState({}, "", "/");
          await loadBanks();
        })();
      },
      onExit: () => setLinking(""),
    });
    handler.open();
  }

  async function connect(bank: "chase" | "capitalone") {
    setError("");
    setLinking(bank);
    const response = await fetch("/api/banks/link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bank }),
    });
    const payload = (await response.json().catch(() => null)) as { linkToken?: string; error?: string } | null;
    if (!response.ok || !payload?.linkToken) {
      setLinking("");
      setError(
        payload?.error === "redirect"
          ? "In the Plaid dashboard, allow this site's address with a trailing slash, then try again."
          : "The bank connection is not ready yet.",
      );
      return;
    }
    await openPlaid(bank, payload.linkToken);
  }

  useEffect(() => {
    if (!window.location.search.includes("oauth_state_id")) return;
    const token = sessionStorage.getItem("ledger-plaid-token");
    const bank = sessionStorage.getItem("ledger-plaid-bank");
    if (!token || (bank !== "chase" && bank !== "capitalone")) return;
    void openPlaid(bank, token, window.location.href);
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    const response = await fetch("/api/expenses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount, category, note, spentOn }),
    });
    setSaving(false);
    if (!response.ok) {
      setError("Enter an amount like 12.40, then try again.");
      return;
    }
    setAmount("");
    setNote("");
    await load();
  }

  async function remove(id: number) {
    setError("");
    const response = await fetch("/api/expenses", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!response.ok) {
      setError("That expense is still there. Try removing it again.");
      return;
    }
    await load();
  }

  return (
    <main className="page">
      <p className="eyebrow">Private ledger</p>
      <h1>{ledger?.name ? ledger.name.split(" ")[0] : "Ledger"}</h1>
      <p className="month">{monthTitle(month)}</p>
      <p className="total">{money((ledger?.totalCents ?? 0) + (banks && !banks.sample ? banks.totalCents : 0))}</p>

      <section className="banks">
        <h2>Banks</h2>
        {banks?.sample ? <p className="sample">Sample data</p> : null}
        <p className="meta">
          {banks?.sample
            ? "Sample Chase checking and Venture X activity. Real transactions connect through Plaid, and the sign-in stays on each bank's own page."
            : "Chase checking and the Capital One Venture X card. On each bank's page, select that account."}
        </p>
        {banks?.configured ? (
          <div className="bank-actions">
            <button className="ghost" type="button" disabled={linking !== ""} onClick={() => void connect("chase")}>
              {linking === "chase" ? "Opening Chase" : "Connect Chase checking"}
            </button>
            <button className="ghost" type="button" disabled={linking !== ""} onClick={() => void connect("capitalone")}>
              {linking === "capitalone" ? "Opening Capital One" : "Connect Venture X"}
            </button>
          </div>
        ) : null}
        <ul className="list">
          {banks?.transactions.map((transaction) => (
            <li key={transaction.id}>
              <strong>{money(transaction.amountCents)}</strong>
              <span className="meta bank-meta">
                {transaction.institutionName}
                {transaction.accountMask ? ` · ${transaction.accountMask}` : ""} · {transaction.name} · {transaction.spentOn}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <form onSubmit={onSubmit}>
        <label>
          <span>Amount</span>
          <input
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            required
          />
        </label>
        <div className="row">
          <label>
            <span>Category</span>
            <select value={category} onChange={(event) => setCategory(event.target.value as (typeof CATEGORIES)[number])}>
              {CATEGORIES.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Date</span>
            <input type="date" value={spentOn} onChange={(event) => setSpentOn(event.target.value)} required />
          </label>
        </div>
        <label>
          <span>Note</span>
          <input
            value={note}
            maxLength={160}
            placeholder="Optional"
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <button type="submit" disabled={saving}>
          {saving ? "Saving" : "Add expense"}
        </button>
        {error ? <p className="error">{error}</p> : null}
      </form>

      {ledger && ledger.expenses.length === 0 ? <p className="empty">Nothing saved this month yet.</p> : null}
      <ul className="list">
        {ledger?.expenses.map((expense) => (
          <li key={expense.id}>
            <strong>{money(expense.amountCents)}</strong>
            <button className="remove" type="button" onClick={() => void remove(expense.id)}>
              Remove
            </button>
            <span className="meta">
              {expense.category}
              {expense.note ? ` · ${expense.note}` : ""} · {expense.spentOn}
            </span>
          </li>
        ))}
      </ul>
      <p className="foot">Each expense stays in your database and comes back the next time you open this page.</p>
    </main>
  );
}
