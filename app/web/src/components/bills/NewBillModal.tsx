"use client";

// 買掛金・売掛金の新規登録のダイアログ。

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BillInput, BillModal, useBillSubmit } from "./BillModal";
import { BILL_KINDS, type BillKind } from "./kinds";

/** 今日から days 日後の日付（YYYY-MM-DD） */
const dateAfter = (days: number) =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

export function NewBillModal({ kind, onClose }: { kind: BillKind; onClose: () => void }) {
  const k = BILL_KINDS[kind];
  const qc = useQueryClient();
  const [form, setForm] = useState(() => ({
    partner: "",
    description: "",
    amount: 0,
    taxAmount: 0,
    issueDate: dateAfter(0),
    dueDate: dateAfter(30),
    invoiceNumber: "",
    note: "",
  }));
  const set = (patch: Partial<typeof form>) => setForm((p) => ({ ...p, ...patch }));
  const { saving, error, submit } = useBillSubmit(`/api/${k.path}`, "保存に失敗しました", () => {
    qc.invalidateQueries({ queryKey: [k.path] });
    onClose();
  });

  function save() {
    const { partner, invoiceNumber, ...rest } = form;
    submit({
      ...rest,
      [k.partnerKey]: partner,
      ...(kind === "receivable" ? { invoiceNumber } : {}),
    });
  }

  const partnerField = (
    <BillInput
      label={`${k.partner}名 *`}
      value={form.partner}
      onChange={(partner) => set({ partner })}
      placeholder={k.partnerPlaceholder}
    />
  );

  return (
    <BillModal
      width="w-[560px]"
      error={error}
      submitLabel={saving ? "保存中…" : "登録"}
      saving={saving}
      onSubmit={save}
      onClose={onClose}
    >
      <h2 className="text-lg font-semibold text-slate-800 mb-4">{k.name} 新規登録</h2>
      <div className="space-y-3">
        {kind === "receivable" ? (
          <div className="grid grid-cols-2 gap-3">
            {partnerField}
            <BillInput
              label="請求書番号"
              value={form.invoiceNumber}
              onChange={(invoiceNumber) => set({ invoiceNumber })}
              placeholder="INV-2026-001"
            />
          </div>
        ) : (
          partnerField
        )}
        <BillInput
          label="件名・摘要 *"
          value={form.description}
          onChange={(description) => set({ description })}
          placeholder={k.descriptionPlaceholder}
        />
        <div className="grid grid-cols-2 gap-3">
          <BillInput
            label="請求金額（税込）*"
            type="number"
            value={form.amount}
            onChange={(amount) => set({ amount })}
          />
          <BillInput
            label="うち消費税額"
            type="number"
            value={form.taxAmount}
            onChange={(taxAmount) => set({ taxAmount })}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <BillInput
            label={`${k.issueDate} *`}
            type="date"
            value={form.issueDate}
            onChange={(issueDate) => set({ issueDate })}
          />
          <BillInput
            label="支払期限 *"
            type="date"
            value={form.dueDate}
            onChange={(dueDate) => set({ dueDate })}
          />
        </div>
        <BillInput label="メモ" value={form.note} onChange={(note) => set({ note })} />
      </div>
    </BillModal>
  );
}
