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

  async function load() {
    const response = await fetch(`/api/expenses?month=${month}`, { cache: "no-store" });
    if (!response.ok) {
      setError("The ledger could not be opened.");
      return;
    }
    setLedger((await response.json()) as Ledger);
  }

  useEffect(() => {
    void load();
  }, [month]);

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
      <p className="total">{money(ledger?.totalCents ?? 0)}</p>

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
