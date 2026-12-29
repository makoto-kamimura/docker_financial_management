"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { PrintButtons } from "../PrintButtons";
import type { SheetRow, Statements } from "../statements";
import type { DepreciationRow } from "@/lib/accounting/depreciation-schedule";
import { incomeStatementLines, type StatementLine } from "@/lib/accounting/income-statement";

// 負の額は「△1,234」（期末商品棚卸高・減価償却累計額・損失など）
const yen = (v: number) => `${v < 0 ? "△" : ""}${Math.abs(v).toLocaleString("ja-JP")}`;

const ymdJa = (ymd: string) => ymd.replaceAll("-", "/");

const LINE_STYLE: Record<StatementLine["kind"], React.CSSProperties> = {
  section: { background: "#dbe4ff", fontWeight: "bold" },
  account: {},
  total: { background: "#e8e8e8", fontWeight: "bold" },
  result: { background: "#dcfce7", fontWeight: "bold" },
};

/** 損益計算書の 1 行（欄の番号・科目コード・科目・金額） */
function PlLine({ line }: { line: StatementLine }) {
  if (line.kind === "section") {
    return (
      <tr style={LINE_STYLE.section}>
        <td colSpan={4}>【{line.label}】</td>
      </tr>
    );
  }
  return (
    <tr style={LINE_STYLE[line.kind]}>
      <td style={{ textAlign: "center" }}>{line.no}</td>
      <td style={{ textAlign: "center", fontSize: "9pt" }}>{line.code}</td>
      <td>
        {line.label}
        {line.rate !== undefined && (
          <span style={{ fontSize: "8pt", color: "#666", marginLeft: "6px" }}>
            （按分{line.rate}%）
          </span>
        )}
      </td>
      <td className="amount">{yen(line.amount ?? 0)}</td>
    </tr>
  );
}

/** 減価償却費の計算（青色申告決算書の 3 ページ目） */
function DepreciationTable({ rows }: { rows: DepreciationRow[] }) {
  const cell = (v: number | null) => (v === null ? "" : yen(v));
  return (
    <table>
      <thead>
        <tr>
          <th>名称</th>
          <th>取得年月</th>
          <th>取得価額（償却保証額）</th>
          <th>償却の基礎になる金額</th>
          <th>償却方法</th>
          <th>耐用年数</th>
          <th>償却率</th>
          <th>償却期間</th>
          <th>本年分の償却費</th>
          <th>未償却残高</th>
          <th>摘要</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td>{r.name}</td>
            <td style={{ textAlign: "center" }}>{ymdJa(r.acquiredOn).slice(0, 7)}</td>
            <td className="amount">
              {yen(r.acquisitionCost)}
              {r.guarantee !== null && <div>（{yen(r.guarantee)}）</div>}
            </td>
            <td className="amount">{cell(r.base)}</td>
            <td style={{ textAlign: "center" }}>{r.method === "declining" ? "定率" : "定額"}</td>
            <td style={{ textAlign: "center" }}>{r.usefulLife}年</td>
            <td style={{ textAlign: "center" }}>{r.rate?.toFixed(3)}</td>
            <td style={{ textAlign: "center" }}>{r.months !== null && `${r.months}/12`}</td>
            <td className="amount">{cell(r.amount)}</td>
            <td className="amount">{cell(r.closing)}</td>
            <td>
              {[
                r.amount === null && !r.disposedOn ? "未計上" : "",
                r.disposedOn ? `${ymdJa(r.disposedOn)} 除却・売却` : "",
              ].join("")}
            </td>
          </tr>
        ))}
        <tr className="total-row">
          <td colSpan={8}>計</td>
          <td className="amount">{yen(rows.reduce((s, r) => s + (r.amount ?? 0), 0))}</td>
          <td className="amount">{yen(rows.reduce((s, r) => s + (r.closing ?? 0), 0))}</td>
          <td />
        </tr>
      </tbody>
    </table>
  );
}

/** 貸借対照表の片側（期首と期末を並べる） */
function BsSide({
  title,
  fiscalYear,
  rows,
  total,
}: {
  title: string;
  fiscalYear: number;
  rows: SheetRow[];
  total: { opening: number; closing: number };
}) {
  return (
    <table>
      <thead>
        <tr>
          <th colSpan={3}>{title}</th>
        </tr>
        <tr>
          <th>科目</th>
          <th style={{ width: "100px" }}>{fiscalYear}年1月1日（期首）</th>
          <th style={{ width: "100px" }}>{fiscalYear}年12月31日（期末）</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <td>{r.name}</td>
            <td className="amount">{r.opening === null ? "" : yen(r.opening)}</td>
            <td className="amount">{yen(r.total)}</td>
          </tr>
        ))}
        <tr className="total-row">
          <td>合計</td>
          <td className="amount">{yen(total.opening)}</td>
          <td className="amount">{yen(total.closing)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function PrintPage() {
  const searchParams = useSearchParams();
  const yearParam = searchParams.get("year");
  const [data, setData] = useState<Statements | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const year = yearParam ?? new Date().getFullYear().toString();
    // 個人事業主の決算書（青色申告）なので、事業の分の実績で作る
    fetch(`/api/closing/statements?year=${year}&scope=business`)
      .then((r) => r.json())
      .then((d) => {
        setData(d);
        setLoading(false);
      });
  }, [yearParam]);

  if (loading) return <div className="p-8 text-center text-gray-500">読み込み中…</div>;
  if (!data) return <div className="p-8 text-center text-gray-500">データがありません</div>;

  const { fiscalYear, pnl, bs, monthly, depreciation, businessProfile, closeStatus } = data;
  const isBlue = businessProfile?.blueReturn ?? false;
  const ownerName = businessProfile?.ownerName ?? "";
  const tradeName = businessProfile?.tradeName ?? "";
  const invoiceNo = businessProfile?.invoiceNumber ?? "";
  const today = new Date().toLocaleDateString("ja-JP");

  const isClosed = closeStatus?.status === "closed";
  const lines = incomeStatementLines({
    ...pnl,
    blueReturnDeduction: isBlue ? pnl.blueReturnDeduction : null,
  });

  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const purchaseTotal = months.reduce((s, m) => s + (monthly[m]?.purchase ?? 0), 0);

  return (
    <>
      {/* 印刷専用スタイル */}
      <style>{`
        @media print {
          body { margin: 0; font-size: 10pt; }
          .no-print { display: none !important; }
          .page-break { page-break-before: always; }
          table { border-collapse: collapse; }
          th, td { font-size: 9pt; }
        }
        body { font-family: 'Hiragino Kaku Gothic Pro', 'Meiryo', sans-serif; }
        .doc-section { margin-bottom: 2rem; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #ccc; padding: 3px 6px; font-size: 10pt; }
        th { background: #f0f0f0; font-weight: bold; text-align: center; }
        .amount { text-align: right; font-family: monospace; }
        .label { font-weight: bold; }
        .total-row { background: #e8e8e8; font-weight: bold; }
        .header-box { border: 2px solid #333; padding: 8px 16px; margin-bottom: 16px; }
      `}</style>

      {/* 印刷ボタン */}
      <PrintButtons />

      <div className="max-w-4xl mx-auto p-8">
        {/* ─────────────────────────── 表紙 ─────────────────────────── */}
        <div className="mb-10 text-center">
          <h1 className="text-2xl font-bold mb-2">{isBlue ? "青色申告決算書" : "収支内訳書"}</h1>
          <p className="text-base text-gray-600">
            {fiscalYear}年1月1日 〜 {fiscalYear}年12月31日
          </p>
          {!isClosed && (
            <p style={{ marginTop: "4px", fontWeight: "bold", color: "#b45309" }}>
              下書き（決算を確定していません）
            </p>
          )}
          <div className="mt-4 inline-block text-left border border-gray-300 rounded px-6 py-3">
            <table style={{ width: "auto", borderCollapse: "separate", border: "none" }}>
              <tbody>
                <tr>
                  <td
                    style={{
                      border: "none",
                      padding: "2px 12px 2px 0",
                      color: "#666",
                      fontSize: "10pt",
                    }}
                  >
                    氏名
                  </td>
                  <td
                    style={{
                      border: "none",
                      padding: "2px 0",
                      fontWeight: "bold",
                      fontSize: "11pt",
                    }}
                  >
                    {ownerName}
                  </td>
                </tr>
                {tradeName && (
                  <tr>
                    <td
                      style={{
                        border: "none",
                        padding: "2px 12px 2px 0",
                        color: "#666",
                        fontSize: "10pt",
                      }}
                    >
                      屋号
                    </td>
                    <td
                      style={{
                        border: "none",
                        padding: "2px 0",
                        fontWeight: "bold",
                        fontSize: "11pt",
                      }}
                    >
                      {tradeName}
                    </td>
                  </tr>
                )}
                {invoiceNo && (
                  <tr>
                    <td
                      style={{
                        border: "none",
                        padding: "2px 12px 2px 0",
                        color: "#666",
                        fontSize: "10pt",
                      }}
                    >
                      登録番号
                    </td>
                    <td style={{ border: "none", padding: "2px 0", fontSize: "10pt" }}>
                      {invoiceNo}
                    </td>
                  </tr>
                )}
                <tr>
                  <td
                    style={{
                      border: "none",
                      padding: "2px 12px 2px 0",
                      color: "#666",
                      fontSize: "10pt",
                    }}
                  >
                    作成日
                  </td>
                  <td style={{ border: "none", padding: "2px 0", fontSize: "10pt" }}>{today}</td>
                </tr>
                {isClosed && closeStatus?.closedAt && (
                  <tr>
                    <td
                      style={{
                        border: "none",
                        padding: "2px 12px 2px 0",
                        color: "#666",
                        fontSize: "10pt",
                      }}
                    >
                      決算確定日
                    </td>
                    <td
                      style={{
                        border: "none",
                        padding: "2px 0",
                        fontSize: "10pt",
                        color: "#059669",
                      }}
                    >
                      {new Date(closeStatus.closedAt).toLocaleDateString("ja-JP")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* ─────────────────── 損益計算書 ─────────────────── */}
        <div className="doc-section">
          <h2 className="text-lg font-bold border-b-2 border-gray-800 mb-3 pb-1">
            損益計算書（{fiscalYear}年1月〜12月）
          </h2>

          <table>
            <thead>
              <tr>
                <th style={{ width: "40px" }}>欄</th>
                <th style={{ width: "80px" }}>科目コード</th>
                <th>科目</th>
                <th style={{ width: "130px" }}>金額（円）</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => (
                <PlLine key={i} line={line} />
              ))}
            </tbody>
          </table>
          {isBlue && (
            <p style={{ marginTop: "4px", fontSize: "8pt", color: "#666" }}>
              欄の番号は、令和7年分の青色申告決算書（一般用）のものです。青色申告特別控除額は、控除・確定申告のページで変えられます（65
              万円は、期限内に e-Tax で申告するなどの条件があります）。
            </p>
          )}
        </div>

        {/* ─────────────────── 月別収支表 ─────────────────── */}
        <div className="doc-section page-break">
          <h2 className="text-lg font-bold border-b-2 border-gray-800 mb-3 pb-1">
            月別収支表（{fiscalYear}年）
          </h2>
          <table>
            <thead>
              <tr>
                <th>月</th>
                <th>収入（円）</th>
                <th>仕入（円）</th>
                <th>売上原価（円）</th>
                <th>経費（円）</th>
                <th>差引利益（円）</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => {
                const d = monthly[m] ?? { revenue: 0, cogs: 0, purchase: 0, expense: 0 };
                const profit = d.revenue - d.cogs - d.expense;
                return (
                  <tr key={m}>
                    <td style={{ textAlign: "center" }}>{m}月</td>
                    <td className="amount">{d.revenue !== 0 ? yen(d.revenue) : ""}</td>
                    <td className="amount">{d.purchase !== 0 ? yen(d.purchase) : ""}</td>
                    <td className="amount">{d.cogs !== 0 ? yen(d.cogs) : ""}</td>
                    <td className="amount">{d.expense !== 0 ? yen(d.expense) : ""}</td>
                    <td className="amount" style={{ fontWeight: profit !== 0 ? "bold" : "normal" }}>
                      {profit !== 0 ? yen(profit) : ""}
                    </td>
                  </tr>
                );
              })}
              <tr className="total-row">
                <td style={{ textAlign: "center" }}>合計</td>
                <td className="amount">{yen(pnl.revenueTotal)}</td>
                <td className="amount">{yen(purchaseTotal)}</td>
                <td className="amount">{yen(pnl.cogsTotal)}</td>
                <td className="amount">{yen(pnl.expenseDeductible)}</td>
                <td className="amount">{yen(pnl.netIncome)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* ─────────────────── 減価償却費の計算 ─────────────────── */}
        {depreciation.length > 0 && (
          <div className="doc-section">
            <h2 className="text-lg font-bold border-b-2 border-gray-800 mb-3 pb-1">
              減価償却費の計算
            </h2>
            <DepreciationTable rows={depreciation} />
          </div>
        )}

        {/* ─────────────────── 貸借対照表（青色申告のみ） ─────────────────── */}
        {isBlue && bs.sheet && (
          <div className="doc-section page-break">
            <h2 className="text-lg font-bold border-b-2 border-gray-800 mb-3 pb-1">
              貸借対照表（{fiscalYear}年12月31日現在）
            </h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "16px",
                alignItems: "start",
              }}
            >
              <BsSide
                title="資産の部"
                fiscalYear={fiscalYear}
                rows={bs.sheet.left}
                total={bs.sheet.leftTotal}
              />
              <BsSide
                title="負債・資本の部"
                fiscalYear={fiscalYear}
                rows={bs.sheet.right}
                total={bs.sheet.rightTotal}
              />
            </div>
          </div>
        )}

        {/* ─────────────────── 事業利用按分計算書 ─────────────────── */}
        {pnl.expenses.some((e) => (e.businessRate ?? 100) < 100) && (
          <div className="doc-section">
            <h2 className="text-lg font-bold border-b-2 border-gray-800 mb-3 pb-1">
              事業利用按分計算書
            </h2>
            <table>
              <thead>
                <tr>
                  <th>科目名</th>
                  <th>支出額（円）</th>
                  <th>事業利用率</th>
                  <th>必要経費（円）</th>
                  <th>家事分（円）</th>
                </tr>
              </thead>
              <tbody>
                {pnl.expenses
                  .filter((e) => (e.businessRate ?? 100) < 100)
                  .map((e) => (
                    <tr key={e.key}>
                      <td>{e.name}</td>
                      <td className="amount">{yen(e.total)}</td>
                      <td style={{ textAlign: "center" }}>{e.businessRate}%</td>
                      <td className="amount">{yen(e.deductible ?? 0)}</td>
                      <td className="amount">{yen(e.total - (e.deductible ?? 0))}</td>
                    </tr>
                  ))}
                <tr className="total-row">
                  <td colSpan={3} style={{ textAlign: "right" }}>
                    按分後経費合計
                  </td>
                  <td className="amount">{yen(pnl.expenseDeductible)}</td>
                  <td className="amount">{yen(pnl.expenseTotal - pnl.expenseDeductible)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        <p style={{ marginTop: "2rem", fontSize: "8pt", color: "#999", textAlign: "right" }}>
          出力日時: {new Date().toLocaleString("ja-JP")} ／{" "}
          {isBlue ? "青色申告" : "白色申告（収支内訳書）"}
        </p>
      </div>
    </>
  );
}

export default function PrintPageWrapper() {
  return (
    <Suspense fallback={<div className="p-8">読み込み中…</div>}>
      <PrintPage />
    </Suspense>
  );
}
