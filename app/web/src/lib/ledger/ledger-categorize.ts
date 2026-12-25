import { z } from "zod";
import type { FinancialRecord } from "@prisma/client";
import { badRequest, notFound } from "@/lib/server/api-error";
import { assertActualsPeriodsEditable, confirmedActualsPeriodIds } from "@/lib/budget/budget-lock";
import { normalizeKeyword, ruleSideOf } from "@/lib/ledger/banktxn-import";
import { entryActualAmount, UNPAIRED } from "@/lib/ledger/ledger-entries";
import type { TenantDb, TenantDbClient } from "@/lib/server/tenant-db";
import { assertNotShopLinked } from "@/lib/ledger/shop-link";
import {
  BusinessInput,
  businessFields,
  loadApportionmentRates,
  resolveBusiness,
  type BusinessSetting,
} from "@/lib/ledger/business-use";

// 明細への科目の紐付け（PATCH /api/bank-transactions/[id]/categorize と
// PATCH /api/card-transactions/[id]/categorize の共通部分）。
//
// 明細は実績の表（financial_records）の 1 行なので、科目を付けた時点でその行が実績になる（転記の操作は無い）。
// 科目を付ける・変える・外すときは、科目（accountId）と実績の金額（amount）を一緒に直す。
// 科目を付けたときは、同じ摘要でまだ未割り当ての同じ種別の明細にも同じ科目を付ける。
// 実績を確定済みの月の明細は変えられない（広げる先からも外す）。
// 事業利用と按分も一緒に変えられる（省略すれば変えない）。按分を省略して事業利用にしたときは、
// 科目の事業利用按分の割合（無ければ 100%）にする（lib/ledger/business-use.ts）。
// learn なら、摘要と科目（と事業利用を指定したときは事業利用も）を学習ルールに覚えさせる。

/** 3 つの PATCH .../[id]/categorize の入力 */
export const CategorizeSchema = BusinessInput.extend({
  categoryAccountId: z.number().int().positive().nullable().optional(),
  learn: z.boolean().optional(),
});
export type CategorizeInput = z.infer<typeof CategorizeSchema>;

/** 監査ログに残す、変えたあとの明細の状態 */
export function categorizedState(r: FinancialRecord) {
  return { categoryAccountId: r.accountId, amount: Number(r.amount), ...businessFields(r) };
}

export async function categorizeEntry(
  db: TenantDb,
  ctx: { tenantId: number },
  kind: "BANK" | "CARD" | "CASH",
  id: number,
  body: CategorizeInput,
) {
  const { tenantId } = ctx;
  const txn = await db.financialRecord.findFirst({ where: { id, kind } });
  if (!txn) throw notFound();

  // 口座間振替（transferGroupId を持つ 2 行）は自己資金の移動であり収入・支出ではない。
  if (txn.transferGroupId) {
    throw badRequest("口座間振替の明細は科目を付けられません");
  }
  // デビット・プリペイド・電子マネーへのチャージも同じく資金の移動であり、
  // 実際の支出はチャージ先の利用明細で計上される（chargeGroupId はチャージ元の明細と
  // 対にした入金側にも付く。入金を収入として数えると二重に効いてしまう）。
  if (txn.chargeToCardId || txn.chargeGroupId) {
    throw badRequest("チャージ（資金移動）の明細は科目を付けられません");
  }
  await assertNotShopLinked(db, [txn.id], "科目を付けられません");
  await assertActualsPeriodsEditable(db, [txn.periodId]);

  let category: { id: number; category: string } | null = null;
  if (body.categoryAccountId === undefined) {
    category = txn.accountId
      ? await db.account.findUniqueOrThrow({
          where: { id: txn.accountId },
          select: { id: true, category: true },
        })
      : null;
  } else if (body.categoryAccountId !== null) {
    category = await db.account.findUnique({
      where: { id: body.categoryAccountId, tenantId },
      select: { id: true, category: true },
    });
    if (!category) throw notFound("科目が見つかりません");
  }

  const before = categorizedState(txn);
  const business: BusinessSetting | undefined = resolveBusiness(
    body,
    category?.id ?? null,
    body.businessUse === true && body.businessRatio == null
      ? await loadApportionmentRates(db)
      : new Map(),
  );
  const actual = (flow: unknown) =>
    category ? entryActualAmount(category.category, Number(flow)) : 0;

  let updatedSiblingCount = 0;

  const updated = await db.$transaction(async (tx) => {
    const row = await tx.financialRecord.update({
      where: { id },
      data: { accountId: category?.id ?? null, amount: actual(txn.flow), ...business },
    });

    if (category === null) return row;

    // 学習ルールは銀行・カードで共有する（TxnCategoryRule はテナント単位のキーワードルールのため）
    if (body.learn) {
      await learnCategoryRule(tx, tenantId, txn.description ?? "", category.id, business, txn.flow);
    }

    // 同じ摘要でまだ未割り当ての、同じ種別（銀行どうし・カードどうし）で同じ向き（入金どうし・出金どうし）の
    // 明細にも同じ科目を付ける（学習ルールと同じ正規化で摘要を比べる。確定済みの月の明細は変えない）。
    // 向きを見るのは、同じ摘要でも入金（割戻金など）と出金（掛金など）で科目が違うことがあるため。
    // 事業利用を指定したときは、その明細にも同じ事業利用を付ける
    const normalizedDesc = normalizeKeyword(txn.description ?? "");
    // 摘要の無い明細どうしは同じ取引とは限らないので、まとめて付けない
    const untagged = normalizedDesc
      ? await tx.financialRecord.findMany({
          where: { kind, accountId: null, id: { not: id }, ...UNPAIRED },
          select: { id: true, description: true, flow: true, periodId: true },
        })
      : [];
    const side = ruleSideOf(Number(txn.flow));
    const sameDesc = untagged.filter(
      (s) =>
        normalizeKeyword(s.description ?? "") === normalizedDesc &&
        ruleSideOf(Number(s.flow)) === side,
    );
    const locked = await confirmedActualsPeriodIds(
      tx,
      sameDesc.map((s) => s.periodId),
    );
    for (const s of sameDesc) {
      if (locked.has(s.periodId)) continue;
      await tx.financialRecord.update({
        where: { id: s.id },
        data: { accountId: category.id, amount: actual(s.flow), ...business },
      });
      updatedSiblingCount++;
    }
    return row;
  });

  return { before, updated, updatedSiblingCount };
}

/**
 * 摘要（店名）と科目の組を、その明細の向き（flow の符号。入金 / 出金）のルールとして学習ルールに覚えさせる
 * （手で付けた科目は優先度 100）。同じ摘要・同じ向きのルールがあれば、科目を付け替える。空の摘要は覚えない。
 * 向きの無い明細（flow が 0）は ANY（両方）で覚える。
 * 事業利用は指定したときだけ覚える（科目だけを変えたときに、覚えた事業利用を消さない）。
 */
export async function learnCategoryRule(
  tx: TenantDbClient,
  tenantId: number,
  description: string,
  categoryAccountId: number,
  business: BusinessSetting | undefined,
  flow: unknown,
): Promise<void> {
  const keyword = normalizeKeyword(description);
  if (keyword === "") return;
  const flowSide = ruleSideOf(Number(flow)) ?? "ANY";
  await tx.txnCategoryRule.upsert({
    where: { tenantId_keyword_flowSide: { tenantId, keyword, flowSide } },
    update: { categoryAccountId, priority: 100, ...business },
    create: { tenantId, keyword, flowSide, categoryAccountId, priority: 100, ...business },
  });
}
