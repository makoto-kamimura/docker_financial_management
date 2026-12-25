"use client";

// 売掛金の入金を登録するダイアログ（売掛金管理とインボイス発行で共用）。
// 登録すると入金の仕訳ができ、インボイスから作った売掛金なら、インボイスも入金済みになる。

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

type PayTarget = {
  id: number;
  customerName: string;
  description: string;
  amount: number | string;
};

export function ReceivablePayModal({
  receivable,
  onClose,
}: {
  receivable: PayTarget;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [paidAmount, setPaidAmount] = useState(Number(receivable.amount));
  const [payCode, setPayCode] = useState("1100");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setSaving(true);
    setError(null);
    const res = await fetch(`/api/receivables/${receivable.id}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paidOn, paidAmount, paymentAccountCode: payCode }),
    });
    if (res.ok) {
      qc.invalidateQueries({ queryKey: ["receivables"] });
      qc.invalidateQueries({ queryKey: ["invoices"] });
      onClose();
    } else {
      const j = await res.json().catch(() => ({}));
      setError((j as { error?: string }).error ?? "処理に失敗しました");
    }
    setSaving(false);
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
      <div className="bg-white rounded-xl shadow-xl w-[440px] p-6">
        <h2 className="text-lg font-semibold text-slate-800 mb-1">入金処理</h2>
        <p className="text-sm text-slate-500 mb-4">
          {receivable.customerName} — {receivable.description}
        </p>
        <div className="space-y-3">
          <label className="block">
            <span className="text-xs font-medium text-slate-600">入金日 *</span>
            <input
              type="date"
              className="input-field mt-1 w-full"
              value={paidOn}
              onChange={(e) => setPaidOn(e.target.value)}
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">入金金額 *</span>
            <input
              type="number"
              className="input-field mt-1 w-full"
              value={paidAmount}
              onChange={(e) => setPaidAmount(Number(e.target.value))}
              min={0}
            />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">入金先口座</span>
            <select
              className="input-field mt-1 w-full"
              value={payCode}
              onChange={(e) => setPayCode(e.target.value)}
            >
              <option value="1100">普通預金</option>
              <option value="1000">現金</option>
            </select>
          </label>
        </div>
        <div className="mt-3 p-3 bg-indigo-50 rounded-lg text-xs text-indigo-700">
          仕訳自動作成: 借方 {payCode === "1100" ? "普通預金" : "現金"} / 貸方 売掛金
        </div>
        {error && <p className="text-red-600 text-sm mt-2">{error}</p>}
        <div className="mt-4 flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-200 text-sm text-slate-600 hover:bg-slate-50"
          >
            キャンセル
          </button>
          <button type="button" onClick={submit} disabled={saving} className="btn-primary">
            {saving ? "処理中…" : "入金確定"}
          </button>
        </div>
      </div>
    </div>
  );
}
