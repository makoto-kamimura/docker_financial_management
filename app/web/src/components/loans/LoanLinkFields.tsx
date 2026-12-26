"use client";

// 借入の追加・編集のモーダルで共通の、予算の連携先と引き落としの入力欄。

import type { AccountRef, BankAccountRef } from "@/components/loans/types";
import { LOANS_HELP } from "@/lib/shared/help-texts";

const LABEL = "block text-sm font-medium text-slate-600 mb-1";
const INPUT = "w-full border border-slate-300 rounded-lg px-3 py-2 text-sm";

type LinkForm = {
  linkedAccountCode: string;
  debitBankAccountId: string;
  debitDay: string;
};
type OnChange = (patch: Partial<LinkForm>) => void;

/** 予算連携先科目（予算連携は住宅ローン以外（カーローン等）でも使える） */
export function LinkedAccountField({
  value,
  onChange,
  accounts,
  emptyLabel,
}: {
  value: string;
  onChange: OnChange;
  accounts: AccountRef[];
  emptyLabel: string;
}) {
  return (
    <div>
      <label className={LABEL}>
        予算連携先科目（住宅ローンは家賃、カーローンは自動車ローン返済）
      </label>
      <select
        value={value}
        onChange={(e) => onChange({ linkedAccountCode: e.target.value })}
        className={INPUT}
      >
        <option value="">{emptyLabel}</option>
        {accounts
          .filter((a) => a.category === "EXPENSE" || a.category === "LIABILITY")
          .map((a) => (
            <option key={a.code} value={a.code}>
              {a.code} {a.name}
            </option>
          ))}
      </select>
      <p className="text-xs text-slate-400 mt-1">{LOANS_HELP.linkedAccount}</p>
    </div>
  );
}

/** 返済の引き落とし口座と日 */
export function DebitFields({
  form,
  onChange,
  bankAccounts,
}: {
  form: Pick<LinkForm, "debitBankAccountId" | "debitDay">;
  onChange: OnChange;
  bankAccounts: BankAccountRef[];
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={LABEL}>引き落とし口座</label>
          <select
            value={form.debitBankAccountId}
            onChange={(e) => onChange({ debitBankAccountId: e.target.value })}
            className={INPUT}
          >
            <option value="">指定しない</option>
            {bankAccounts.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={LABEL}>引き落とし日（毎月）</label>
          <input
            type="number"
            min={1}
            max={31}
            placeholder="27"
            value={form.debitDay}
            onChange={(e) => onChange({ debitDay: e.target.value })}
            className={INPUT}
          />
        </div>
      </div>
      <p className="text-xs text-slate-400 -mt-2">{LOANS_HELP.debit}</p>
    </>
  );
}
