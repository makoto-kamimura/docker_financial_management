import { NextResponse } from "next/server";
import { z } from "zod";
import type { LedgerKind } from "@prisma/client";
import { withApi } from "@/lib/server/api-handler";
import { actualRows } from "@/lib/ledger/actuals";
import { actualWhere, scopedAmount, ScopeQuery } from "@/lib/ledger/scope";
import { closedThroughYear } from "@/lib/accounting/closing-lock";

// GET /api/financials/matrix?year=YYYY
//   … 実績管理のテーブル表示モード（勘定科目 × 月）用。指定年度の実績を明細のまま返す。
//     予算（/api/budgets）と同じ形で返し、クライアント側で科目 × 月に組み替える
//     （lib/shared/financial-matrix.ts）。同じ科目・月に複数明細が存在しうる点が予算と異なる。
// 実績 1 行の出どころ。セルの内訳モーダルで「どこから入った実績か」を示すために使う。
// 明細（現金・銀行・カード）はその明細の日付・摘要・口座名、仕訳連動は仕訳の摘要を添える。
// 明細分け（通販の注文）の商品ごとの行（内訳）は、紐付けた明細の種別・口座名と「明細の摘要（商品名）」を添える。
// どれでもない行は、科目×月へ直接入れていたころの実績（過去の直接入力）。
type EntryPart = {
  kind: LedgerKind | null;
  date: Date | null;
  description: string | null;
  bankAccount: { name: string } | null;
  cardAccount: { name: string } | null;
};
type SourceRecord = EntryPart & {
  journalEntry: { id: number; transactionDate: Date; description: string } | null;
  splitOf: EntryPart | null;
};

const ENTRY_SOURCE_KIND = { CASH: "cash", BANK: "bank", CARD: "card" } as const;

function recordSource(r: SourceRecord) {
  if (r.splitOf?.kind) {
    const p = r.splitOf;
    return {
      kind: ENTRY_SOURCE_KIND[p.kind!],
      date: p.date,
      description: `${p.description ?? ""}（${r.description ?? ""}）`,
      accountName: p.bankAccount?.name ?? p.cardAccount?.name ?? "現金",
    };
  }
  if (r.kind) {
    return {
      kind: ENTRY_SOURCE_KIND[r.kind],
      date: r.date,
      description: r.description,
      accountName: r.bankAccount?.name ?? r.cardAccount?.name ?? "現金",
    };
  }
  if (r.journalEntry) {
    return {
      kind: "journal" as const,
      date: r.journalEntry.transactionDate,
      description: r.journalEntry.description,
      accountName: null,
    };
  }
  return { kind: "direct" as const, date: null, description: null, accountName: null };
}

export const GET = withApi({
  role: "viewer",
  // scope=business（個人事業主モード）は事業の分の実績だけ。amount は事業の分、fullAmount は明細の全額
  querySchema: ScopeQuery.extend({ year: z.coerce.number().int().optional() }),
  handler: async ({ user, db, query }) => {
    const { tenantId } = user;
    const year = query.year ?? new Date().getFullYear();

    const records = actualRows(
      await db.financialRecord.findMany({
        where: { tenantId, ...actualWhere(query.scope), period: { fiscalYear: year } },
        include: {
          account: { select: { id: true, code: true, name: true, category: true } },
          period: { select: { fiscalYear: true, month: true } },
          // 同じ科目・月に複数行あるセルは「◯件」を押すと内訳モーダルを出す。
          // どこから入った実績なのかが分かるよう、明細の口座と仕訳を添える。
          journalEntry: { select: { id: true, transactionDate: true, description: true } },
          bankAccount: { select: { name: true } },
          cardAccount: { select: { name: true } },
          splitOf: {
            select: {
              kind: true,
              date: true,
              description: true,
              bankAccount: { select: { name: true } },
              cardAccount: { select: { name: true } },
            },
          },
        },
        orderBy: [{ account: { code: "asc" } }, { period: { month: "asc" } }, { id: "asc" }],
      }),
    );

    const [years, confirmed, closedYear] = await Promise.all([
      db.period.findMany({
        where: { tenantId },
        select: { fiscalYear: true },
        distinct: ["fiscalYear"],
        orderBy: { fiscalYear: "asc" },
      }),
      // 実績を確定済みの月（一覧の月の見出しに鍵の印を付ける）
      db.actualsConfirmation.findMany({
        where: { tenantId, period: { fiscalYear: year } },
        select: { period: { select: { month: true } } },
      }),
      closedThroughYear(db),
    ]);

    return NextResponse.json({
      year,
      data: records.map((r) => ({
        id: r.id,
        amount: scopedAmount(r, query.scope),
        fullAmount: Number(r.amount),
        businessRatio: (r.kind || r.splitOfId) && r.businessUse ? Number(r.businessRatio) : null,
        journalEntryId: r.journalEntryId,
        account: r.account,
        period: r.period,
        createdAt: r.createdAt,
        source: recordSource(r),
      })),
      years: years.map((y) => y.fiscalYear),
      confirmedMonths: confirmed.map((c) => c.period.month).sort((a, b) => a - b),
      // 決算を確定した年度（とそれより前の年度）は、どの月も変えられない
      yearClosed: closedYear !== null && year <= closedYear,
    });
  },
});
