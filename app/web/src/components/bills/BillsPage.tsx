"use client";

// 買掛金管理・売掛金管理の画面。違うのは言葉と API の場所だけ（kinds.ts）。

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { AppShell } from "@/components/AppShell";
import { InfoNote } from "@/components/Explain";
import { YearBadge } from "@/components/YearBadge";
import { useFiscalYear } from "@/lib/client/use-fiscal-year";
import { useViewMode } from "@/lib/client/use-view-mode";
import { BillPayModal } from "./BillPayModal";
import { BILL_KINDS, type Bill, type BillKind } from "./kinds";
import { NewBillModal } from "./NewBillModal";
import { Notice } from "@/components/ui";
import { ensureOk } from "@/lib/client/ensure-ok";

const yen = (v: number | string) =>
  Number(v).toLocaleString("ja-JP", { style: "currency", currency: "JPY" });

function statusBadge(status: string, k: (typeof BILL_KINDS)[BillKind]) {
  if (status === "overdue") return { label: "延滞", cls: "bg-red-100 text-red-700" };
  if (status === "paid") return { label: k.paid, cls: "bg-emerald-100 text-emerald-700" };
  return { label: k.open, cls: "bg-amber-100 text-amber-700" };
}

function isOverdue(p: Bill) {
  return p.status === "open" && new Date(p.dueDate) < new Date();
}

export function BillsPage({ kind }: { kind: BillKind }) {
  const k = BILL_KINDS[kind];
  const viewMode = useViewMode();
  // 対象年度は左のメニューで選ぶ（全画面で共通）
  const year = useFiscalYear();
  const [status, setStatus] = useState("all");
  const [showNew, setShowNew] = useState(false);
  const [paying, setPaying] = useState<Bill | null>(null);
  const qc = useQueryClient();

  const { data: list = [], isLoading } = useQuery({
    queryKey: [k.path, year, status],
    queryFn: () =>
      fetch(`/api/${k.path}?year=${year}&status=${status}`)
        .then((r) => r.json())
        .then((r) => r.data as Bill[]),
  });

  const delMut = useMutation({
    mutationFn: (id: number) =>
      ensureOk(fetch(`/api/${k.path}/${id}`, { method: "DELETE" }), "削除に失敗しました"),
    onSuccess: () => qc.invalidateQueries({ queryKey: [k.path] }),
  });

  const totalOpen = list
    .filter((p) => p.status === "open")
    .reduce((s, p) => s + Number(p.amount), 0);

  const overdueList = list.filter((p) => isOverdue(p));

  return (
    <AppShell>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="page-title">{k.name}管理</h1>
          <p className="text-sm text-slate-500 mt-0.5">{k.lead}</p>
        </div>
        <button type="button" onClick={() => setShowNew(true)} className="btn-primary">
          + {k.name} 登録
        </button>
      </div>

      {viewMode === "sole" && <InfoNote>{k.soleHelp}</InfoNote>}

      {delMut.error && (
        <Notice tone="error" className="mb-4">
          {delMut.error.message}
        </Notice>
      )}

      {/* サマリカード */}
      <div className="grid grid-cols-3 gap-4 mb-6">
        <div className="card">
          <p className="text-xs font-medium text-slate-500 mb-1">{k.open}合計</p>
          <p className="text-xl font-bold text-slate-800">{yen(totalOpen)}</p>
        </div>
        <div className="card">
          <p className="text-xs font-medium text-slate-500 mb-1">{k.open}件数</p>
          <p className="text-xl font-bold text-slate-800">
            {list.filter((p) => p.status === "open").length} 件
          </p>
        </div>
        <div className={`card ${overdueList.length > 0 ? "border-red-200 bg-red-50/50" : ""}`}>
          <p className="text-xs font-medium text-slate-500 mb-1">延滞件数</p>
          <p
            className={`text-xl font-bold ${overdueList.length > 0 ? "text-red-600" : "text-slate-800"}`}
          >
            {overdueList.length} 件
          </p>
        </div>
      </div>

      {/* フィルタ */}
      <div className="flex items-center gap-3 mb-4">
        <YearBadge />
        <div className="flex gap-1">
          {[
            ["all", "全件"],
            ["open", k.open],
            ["paid", k.paid],
            ["overdue", "延滞"],
          ].map(([v, l]) => (
            <button
              key={v}
              type="button"
              onClick={() => setStatus(v)}
              className={`text-xs px-3 py-1.5 rounded-lg border font-medium transition-colors ${
                status === v
                  ? "bg-indigo-600 text-white border-indigo-600"
                  : "bg-white text-slate-600 border-slate-200 hover:border-slate-300"
              }`}
            >
              {l}
            </button>
          ))}
        </div>
        <span className="text-xs text-slate-400">{list.length} 件</span>
      </div>

      {isLoading ? (
        <p className="text-slate-400 text-sm">読み込み中…</p>
      ) : list.length === 0 ? (
        <div className="card text-center py-12 text-slate-400">
          <p className="text-sm">{k.name}データがありません。</p>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-slate-500 border-b border-slate-100">
                <th className="text-left py-2.5 font-medium pl-1">{k.partner}</th>
                <th className="text-left py-2.5 font-medium">件名</th>
                <th className="text-right py-2.5 font-medium">請求金額</th>
                <th className="text-left py-2.5 font-medium">{k.issueDateShort}</th>
                <th className="text-left py-2.5 font-medium">支払期限</th>
                <th className="text-center py-2.5 font-medium">状態</th>
                <th className="text-right py-2.5 font-medium">{k.pay}日</th>
                <th className="w-28"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {list.map((p) => {
                const overdue = isOverdue(p);
                const st = overdue ? "overdue" : p.status;
                const badge = statusBadge(st, k);
                return (
                  <tr
                    key={p.id}
                    className={`hover:bg-slate-50/60 ${overdue ? "bg-red-50/20" : ""}`}
                  >
                    <td className="py-2.5 pl-1 font-medium text-slate-800">{p[k.partnerKey]}</td>
                    <td className="py-2.5 text-slate-600 text-xs max-w-[160px] truncate">
                      {p.description}
                    </td>
                    <td className="py-2.5 text-right font-bold">{yen(p.amount)}</td>
                    <td className="py-2.5 text-slate-500 text-xs">
                      {new Date(p.issueDate).toLocaleDateString("ja-JP")}
                    </td>
                    <td
                      className={`py-2.5 text-xs ${overdue ? "text-red-600 font-semibold" : "text-slate-500"}`}
                    >
                      {new Date(p.dueDate).toLocaleDateString("ja-JP")}
                    </td>
                    <td className="py-2.5 text-center">
                      <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${badge.cls}`}>
                        {badge.label}
                      </span>
                    </td>
                    <td className="py-2.5 text-right text-xs text-slate-500">
                      {p.paidOn ? new Date(p.paidOn).toLocaleDateString("ja-JP") : "—"}
                    </td>
                    <td className="py-2.5">
                      <div className="flex items-center gap-2 justify-end pr-1">
                        {p.status === "open" && (
                          <button
                            type="button"
                            onClick={() => setPaying(p)}
                            className="text-xs px-2.5 py-1 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700"
                          >
                            {k.pay}処理
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (confirm("削除しますか？")) delMut.mutate(p.id);
                          }}
                          className="text-xs text-red-400 hover:text-red-600"
                        >
                          削除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showNew && <NewBillModal kind={kind} onClose={() => setShowNew(false)} />}
      {paying && <BillPayModal kind={kind} bill={paying} onClose={() => setPaying(null)} />}
    </AppShell>
  );
}
