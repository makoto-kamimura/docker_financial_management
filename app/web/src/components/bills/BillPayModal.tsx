"use client";

// 買掛金の支払・売掛金の入金を登録するダイアログ（売掛金は、インボイス発行の画面でも使う）。
// 登録すると、支払・入金の仕訳ができる。

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BillField, BillInput, BillModal, useBillSubmit } from "./BillModal";
import { BILL_KINDS, type Bill, type BillKind } from "./kinds";

const PAY_ACCOUNTS = [
  { code: "1100", name: "普通預金" },
  { code: "1000", name: "現金" },
];

export function BillPayModal({
  kind,
  bill,
  onClose,
}: {
  kind: BillKind;
  bill: Pick<Bill, "id" | "supplierName" | "customerName" | "description" | "amount">;
  onClose: () => void;
}) {
  const k = BILL_KINDS[kind];
  const qc = useQueryClient();
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [paidAmount, setPaidAmount] = useState(Number(bill.amount));
  const [payCode, setPayCode] = useState("1100");
  const { saving, error, submit } = useBillSubmit(
    `/api/${k.path}/${bill.id}/pay`,
    "処理に失敗しました",
    () => {
      for (const key of k.paidKeys) qc.invalidateQueries({ queryKey: [key] });
      onClose();
    },
  );

  return (
    <BillModal
      width="w-[440px]"
      error={error}
      submitLabel={saving ? "処理中…" : `${k.pay}確定`}
      saving={saving}
      onSubmit={() => submit({ paidOn, paidAmount, paymentAccountCode: payCode })}
      onClose={onClose}
    >
      <h2 className="text-lg font-semibold text-slate-800 mb-1">{k.pay}処理</h2>
      <p className="text-sm text-slate-500 mb-4">
        {bill[k.partnerKey]} — {bill.description}
      </p>
      <div className="space-y-3">
        <BillInput label={`${k.pay}日 *`} type="date" value={paidOn} onChange={setPaidOn} />
        <BillInput
          label={`${k.pay}金額 *`}
          type="number"
          value={paidAmount}
          onChange={setPaidAmount}
        />
        <BillField label={k.accountLabel}>
          <select
            className="input-field mt-1 w-full"
            value={payCode}
            onChange={(e) => setPayCode(e.target.value)}
          >
            {PAY_ACCOUNTS.map((a) => (
              <option key={a.code} value={a.code}>
                {a.name}
              </option>
            ))}
          </select>
        </BillField>
      </div>
      <div className="mt-3 p-3 bg-indigo-50 rounded-lg text-xs text-indigo-700">
        仕訳自動作成: {k.journal(payCode === "1100" ? "普通預金" : "現金")}
      </div>
    </BillModal>
  );
}
