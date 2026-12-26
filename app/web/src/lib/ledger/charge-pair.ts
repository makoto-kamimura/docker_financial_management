import type { TenantDbClient } from "@/lib/server/tenant-db";
import { badRequest, notFound } from "@/lib/server/api-error";
import { validateChargePair } from "@/lib/ledger/charge-link";
import { CARD } from "@/lib/ledger/ledger-entries";
import { assertNotShopLinked } from "@/lib/ledger/shop-link";

// チャージ元（銀行・カードの明細）と、チャージ先のカードに入った明細を対にするときの、DB を読む部分。
// 対にできるかの判定は lib/ledger/charge-link.ts。

/** 対にするチャージ先の明細を読み、対にできるかを確かめる */
export async function findChargePair(db: TenantDbClient, pairTxnId: number, targetCardId: number) {
  await assertNotShopLinked(db, [pairTxnId], "チャージにできません");
  const pair = await db.financialRecord.findFirst({
    where: { id: pairTxnId, ...CARD },
    select: {
      id: true,
      cardAccountId: true,
      periodId: true,
      chargeGroupId: true,
      chargeToCardId: true,
    },
  });
  if (!pair) throw notFound("チャージ先の明細が見つかりません");
  const error = validateChargePair(
    {
      id: pair.id,
      accountId: pair.cardAccountId!,
      chargeGroupId: pair.chargeGroupId,
      transferToAccountId: pair.chargeToCardId,
    },
    targetCardId,
  );
  if (error) throw badRequest(error);
  return { id: pair.id, periodId: pair.periodId };
}

/** 既に対になっているカードの明細（解除・付け替えのときに一緒に外す。txnId の明細そのものは除く） */
export async function pairedCardTxnIds(
  db: TenantDbClient,
  chargeGroupId: string | null,
  txnId: number,
): Promise<number[]> {
  if (!chargeGroupId) return [];
  const rows = await db.financialRecord.findMany({
    where: { chargeGroupId, id: { not: txnId }, ...CARD },
    select: { id: true },
  });
  return rows.map((t) => t.id);
}
