"use client";

// 適格請求書の印刷（/invoices/print?id=）。インボイス発行の「印刷」から別のタブで開く。
// 発行者と登録番号は、設定の基本設定（事業者情報）と法人・事業者情報から出す。

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { invoiceIssuerName, invoiceTaxGroupsFor, REDUCED_TAX_RATE } from "@/lib/accounting/invoice";

type Invoice = {
  invoiceNumber: string;
  customerName: string;
  customerAddress: string | null;
  issueDate: string;
  dueDate: string;
  status: string;
  subtotal: string;
  taxAmount: string;
  total: string;
  note: string | null;
  lines: {
    id: number;
    description: string;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    amount: string;
  }[];
};
type Tenant = { type: string; name: string };
type Profile = { tradeName: string | null; ownerName: string; invoiceNumber: string | null };

const yen = (v: number | string) => `¥${Number(v).toLocaleString("ja-JP")}`;
const day = (iso: string) => iso.slice(0, 10).replaceAll("-", "/");
const rateLabel = (rate: number) => (rate === 0 ? "非課税" : `${Math.round(rate * 100)}%`);

async function getData<T>(url: string): Promise<T | null> {
  const res = await fetch(url);
  return res.ok ? ((await res.json()).data as T) : null;
}

function InvoicePrint() {
  const id = Number(useSearchParams().get("id"));
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      Number.isInteger(id) && id > 0 ? getData<Invoice>(`/api/invoices/${id}`) : null,
      getData<Tenant[]>("/api/tenants"),
      getData<Profile>("/api/business-profile"),
    ])
      .then(([i, t, p]) => {
        setInvoice(i);
        setTenant(t?.[0] ?? null);
        setProfile(p);
      })
      .catch(() => setInvoice(null))
      .finally(() => setLoading(false));
  }, [id]);

  if (loading) return <div className="p-8 text-center text-gray-500">読み込み中…</div>;
  if (!invoice || !tenant)
    return <div className="p-8 text-center text-gray-500">インボイスが見つかりません</div>;

  const registrationNumber = profile?.invoiceNumber?.trim() ?? "";
  const lines = invoice.lines.map((l) => ({
    ...l,
    amount: Number(l.amount),
    taxRate: Number(l.taxRate),
  }));
  const groups = invoiceTaxGroupsFor(lines, Number(invoice.taxAmount));
  const hasReduced = lines.some((l) => l.taxRate === REDUCED_TAX_RATE);

  return (
    <>
      <style>{`
        @media print {
          body { margin: 0; }
          .no-print { display: none !important; }
        }
        .invoice table { width: 100%; border-collapse: collapse; }
        .invoice th, .invoice td { border: 1px solid #ccc; padding: 4px 8px; font-size: 10pt; }
        .invoice th { background: #f0f0f0; text-align: center; }
        .invoice .amount { text-align: right; white-space: nowrap; }
      `}</style>

      <div className="no-print flex justify-end gap-2 p-4">
        <button
          onClick={() => window.print()}
          className="px-4 py-2 bg-indigo-600 text-white text-sm rounded-lg shadow hover:bg-indigo-700"
        >
          印刷 / PDF保存
        </button>
        <button
          onClick={() => window.close()}
          className="px-4 py-2 border border-gray-300 text-sm rounded-lg shadow hover:bg-gray-50"
        >
          閉じる
        </button>
      </div>

      {(invoice.status === "draft" || registrationNumber === "") && (
        <div className="no-print max-w-3xl mx-auto px-8 space-y-1 text-sm text-amber-700">
          {invoice.status === "draft" && <p>このインボイスは下書きです。</p>}
          {registrationNumber === "" && (
            <p>
              インボイス登録番号が入っていません。設定の基本設定（事業者情報）で入れると、ここに出ます。
            </p>
          )}
        </div>
      )}

      <div className="invoice max-w-3xl mx-auto p-8 text-gray-900">
        <h1 className="text-2xl font-bold text-center mb-8">請求書</h1>

        <div className="flex justify-between gap-8 mb-6 text-sm">
          <div>
            <p className="text-lg font-bold border-b border-gray-400 pb-1 mb-1">
              {invoice.customerName} 御中
            </p>
            {invoice.customerAddress && <p>{invoice.customerAddress}</p>}
          </div>
          <div className="text-right space-y-0.5">
            <p>請求番号: {invoice.invoiceNumber}</p>
            <p>発行日: {day(invoice.issueDate)}</p>
            <p>支払期限: {day(invoice.dueDate)}</p>
            <p className="font-bold pt-2">{invoiceIssuerName(tenant, profile)}</p>
            {registrationNumber && <p>登録番号: {registrationNumber}</p>}
          </div>
        </div>

        <p className="text-lg font-bold mb-4">ご請求金額（税込）: {yen(invoice.total)}</p>

        <table>
          <thead>
            <tr>
              <th>品目・内容</th>
              <th>数量</th>
              <th>単価</th>
              <th>税率</th>
              <th>金額（税抜）</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.description}
                  {l.taxRate === REDUCED_TAX_RATE && " ※"}
                </td>
                <td className="amount">{Number(l.quantity).toLocaleString("ja-JP")}</td>
                <td className="amount">{yen(l.unitPrice)}</td>
                <td className="amount">{rateLabel(l.taxRate)}</td>
                <td className="amount">{yen(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {hasReduced && <p className="text-xs mt-1">※ は軽減税率の対象です。</p>}

        <div className="flex justify-end mt-6">
          <table style={{ width: "auto" }}>
            <thead>
              <tr>
                <th>税率</th>
                <th>対象額（税抜）</th>
                <th>消費税</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.taxRate}>
                  <td>{rateLabel(g.taxRate)}</td>
                  <td className="amount">{yen(g.subtotal)}</td>
                  <td className="amount">{yen(g.tax)}</td>
                </tr>
              ))}
              <tr className="font-bold">
                <td>合計</td>
                <td className="amount">{yen(invoice.subtotal)}</td>
                <td className="amount">{yen(invoice.taxAmount)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {invoice.note && (
          <div className="mt-6 text-sm">
            <p className="font-bold">備考</p>
            <p className="whitespace-pre-wrap">{invoice.note}</p>
          </div>
        )}
      </div>
    </>
  );
}

export default function InvoicePrintPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-gray-500">読み込み中…</div>}>
      <InvoicePrint />
    </Suspense>
  );
}
