import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { assertActualsDateEditable } from "@/lib/budget/budget-lock";
import { badRequest, notFound } from "@/lib/server/api-error";
import { resolvePeriod } from "@/lib/accounting/period";
import { invalidateClosingCaches } from "@/lib/server/closing-cache";
import { ACCUMULATED_DEPRECIATION_ACCOUNT_CODE } from "@/lib/accounting/business-accounts";
import { depreciationForYear, depreciationUnsupportedReason } from "@/lib/accounting/depreciation";

// 償却費科目。モード別の科目コード（個人事業主 7600 / 法人 C7300）に対応する。
const DEPRECIATION_EXPENSE_ACCOUNT_CODES = ["7600", "C7300"];

// POST /api/fixed-assets/[id]/depreciate?year= … 年次償却の計上（editor 以上）
//   額の計算は lib/accounting/depreciation.ts（年度は暦年。取得した年は月割り）
export const POST = withApi({
  role: "editor",
  querySchema: z.object({ year: z.coerce.number().int().optional() }),
  handler: async ({ user, db, id, query }) => {
    const { tenantId } = user;
    const fiscalYear = query.year ?? new Date().getFullYear();

    const asset = await db.fixedAsset.findUnique({
      where: { id, tenantId },
      include: { depreciations: { select: { fiscalYear: true } } },
    });
    if (!asset) throw notFound();
    if (asset.disposedOn) throw badRequest("除却した資産の償却は計上できません");
    if (asset.depreciations.some((d) => d.fiscalYear === fiscalYear)) {
      throw badRequest(`${fiscalYear}年度の償却は既に計上済みです`);
    }

    const target = {
      acquiredOn: asset.acquiredOn,
      acquisitionCost: Number(asset.acquisitionCost),
      usefulLife: asset.usefulLife,
      method: asset.method,
    };
    const reason = depreciationUnsupportedReason(target);
    if (reason) throw badRequest(reason);
    const result = depreciationForYear(target, fiscalYear);
    if (!result) {
      throw badRequest(`${fiscalYear}年度は、この資産を取得する前なので償却を計上できません`);
    }
    const { amount } = result;
    if (amount === 0) throw badRequest(`${fiscalYear}年度に償却する額はありません（償却済み）`);

    // 科目が無いまま進めると、償却だけが記録されて経費に入らないので、書き込む前に止める
    const deprAccount = await db.account.findFirst({
      where: { tenantId, code: { in: DEPRECIATION_EXPENSE_ACCOUNT_CODES } },
    });
    if (!deprAccount) {
      throw badRequest(
        "減価償却費の科目（コード 7600）がありません。設定の「科目名設定」で追加してください",
      );
    }

    // 償却費は 12 月の実績に計上するため、その月の実績が確定済みなら償却前に止める
    await assertActualsDateEditable(db, tenantId, new Date(fiscalYear, 11, 1));

    // 帳簿価額は、計上した年のうち最も新しい年の末の額にする（古い年をあとから計上しても戻らない）
    const latestYear = Math.max(fiscalYear, ...asset.depreciations.map((d) => d.fiscalYear));
    const bookValue = depreciationForYear(target, latestYear)!.closing;

    const depreciation = await db.$transaction(async (tx) => {
      const created = await tx.depreciation.create({
        data: { fixedAssetId: asset.id, fiscalYear, amount },
      });
      await tx.fixedAsset.update({ where: { id: asset.id }, data: { bookValue } });

      const period = await resolvePeriod(tx, tenantId, fiscalYear, 12);
      await tx.financialRecord.create({
        data: { tenantId, accountId: deprAccount.id, periodId: period.id, amount },
      });

      // D-5d-4: 監査証跡として複式仕訳（Dr 減価償却費/Cr 減価償却累計額）も記録する
      // （対照科目が整備されている場合のみ）。choke-point 同期は呼ばない — 既に上で直接
      // FinancialRecord を書いているため、同期すると同じ科目に二重計上してしまう。
      // 減価償却累計額の科目が無いテナントでは、仕訳を作らず実績だけを書く。
      const accumulatedAccount = await tx.account.findFirst({
        where: { tenantId, code: ACCUMULATED_DEPRECIATION_ACCOUNT_CODE },
      });
      if (accumulatedAccount) {
        await tx.journalEntry.create({
          data: {
            tenantId,
            transactionDate: new Date(fiscalYear, 11, 31),
            description: `${asset.name} ${fiscalYear}年度償却（自動仕訳）`,
            paymentMethod: "other",
            taxCategory: "non_taxable",
            details: {
              create: [
                { side: "debit", accountId: deprAccount.id, amount },
                { side: "credit", accountId: accumulatedAccount.id, amount },
              ],
            },
          },
        });
      }
      return created;
    });

    await invalidateClosingCaches(tenantId, fiscalYear);

    return NextResponse.json({ data: depreciation }, { status: 201 });
  },
});
