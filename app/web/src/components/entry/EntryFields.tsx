"use client";

// 予算（カレンダー）と現金の明細で共通の、登録の入力欄（支出・収入の切り替え、摘要、科目、金額）。

import type { ReactNode } from "react";

export type EntryForm = {
  description: string;
  accountCode: string;
  amount: string;
  direction: "income" | "expense";
};

export const BLANK_ENTRY: EntryForm = {
  description: "",
  accountCode: "",
  amount: "",
  direction: "expense",
};

export function SmallField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-[10px] text-slate-500">{label}</label>
      {children}
    </div>
  );
}

export function EntryFields<A extends { code: string; name: string }>({
  form,
  onChange,
  accounts,
  accountName,
  descriptionPlaceholder,
  amountPlaceholder,
  children,
}: {
  form: EntryForm;
  onChange: (patch: Partial<EntryForm>) => void;
  /** 選んでいる向き（支出・収入）の科目 */
  accounts: A[];
  /** 科目の名前の出し方。省くと name */
  accountName?: (account: A) => string;
  descriptionPlaceholder: string;
  amountPlaceholder: string;
  /** 支出・収入の切り替えの下に足す欄 */
  children?: ReactNode;
}) {
  return (
    <>
      <div className="flex rounded-lg overflow-hidden border border-slate-200 text-xs">
        {(["expense", "income"] as const).map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => onChange({ direction: d, accountCode: "" })}
            className={`flex-1 py-1.5 font-medium transition-colors ${
              form.direction === d
                ? d === "expense"
                  ? "bg-rose-500 text-white"
                  : "bg-emerald-500 text-white"
                : "bg-white text-slate-500 hover:bg-slate-50"
            }`}
          >
            {d === "expense" ? "支出" : "収入"}
          </button>
        ))}
      </div>
      {children}
      <SmallField label="摘要">
        <input
          type="text"
          required
          placeholder={descriptionPlaceholder}
          value={form.description}
          onChange={(e) => onChange({ description: e.target.value })}
          className="input-field text-xs"
        />
      </SmallField>
      <SmallField label={form.direction === "expense" ? "支出科目" : "収入科目"}>
        <select
          required
          value={form.accountCode}
          onChange={(e) => onChange({ accountCode: e.target.value })}
          className="input-field text-xs"
        >
          <option value="">選択してください</option>
          {accounts.map((a) => (
            <option key={a.code} value={a.code}>
              {a.code} {accountName ? accountName(a) : a.name}
            </option>
          ))}
        </select>
      </SmallField>
      <SmallField label="金額（円）">
        <input
          type="number"
          required
          min={1}
          placeholder={amountPlaceholder}
          value={form.amount}
          onChange={(e) => onChange({ amount: e.target.value })}
          className="input-field text-xs"
        />
      </SmallField>
    </>
  );
}
