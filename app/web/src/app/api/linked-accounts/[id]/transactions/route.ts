import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { notFound } from "@/lib/server/api-error";
import { CARD, ENTRY_REFS_INCLUDE, toCardTxn } from "@/lib/ledger/ledger-entries";
import { assertActualsPeriodsEditable } from "@/lib/budget/budget-lock";
import { ManualTxnInput, readManualTxn, saveManualTxn } from "@/lib/ledger/manual-entry";
import { invalidateActualsCaches } from "@/lib/server/closing-cache";

// GET /api/linked-accounts/[id]/transactions … カード利用明細（直近 200 件）
export const GET = withApi({
  role: "viewer",
  handler: async ({ user, db, id }) => {
    const account = await db.linkedAccount.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!account) throw notFound();

    // チャージ（資金移動）の明細はチャージ先を表示し、科目を付けず実績に入れない
    const txns = await db.financialRecord.findMany({
      where: { ...CARD, cardAccountId: id },
      orderBy: { date: "desc" },
      take: 200,
      include: ENTRY_REFS_INCLUDE,
    });
    return NextResponse.json({ data: txns.map(toCardTxn) });
  },
});

// POST /api/linked-accounts/[id]/transactions … 手動登録（JSON）。CSV は POST /api/imports
export const POST = withApi({
  role: "editor",
  handler: async ({ req, user, db, id, audit }) => {
    const account = await db.linkedAccount.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!account) throw notFound("account not found");

    const body = await readManualTxn(req, ManualTxnInput);
    const saved = await saveManualTxn(
      db,
      user.tenantId,
      { kind: "CARD", accountId: id, businessUse: account.businessUse },
      body,
      // 画面からは +利用 / −返金 で受け取り、明細の表の +入金 / −出金 に直して保存する
      { flow: -body.amount },
    );

    await invalidateActualsCaches(user.tenantId);
    await audit("create_card_txn", `linked_account:${id}:${saved.id}`);
    return NextResponse.json({ data: toCardTxn(saved) }, { status: 201 });
  },
});

// DELETE /api/linked-accounts/[id]/transactions?txnId= … 明細 1 件の削除
export const DELETE = withApi({
  role: "editor",
  querySchema: z.object({ txnId: z.coerce.number().int().positive() }),
  handler: async ({ user, db, id, query, audit }) => {
    const account = await db.linkedAccount.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!account) throw notFound();

    // チャージとして対にしていた明細（チャージ元の銀行明細・カード明細）は実在する記録なので
    // 一緒には消さず、紐付けだけ外して科目を付けられる状態に戻す
    const target = await db.financialRecord.findFirst({
      where: { id: query.txnId, ...CARD, cardAccountId: id },
      select: { chargeGroupId: true, periodId: true },
    });
    if (!target) throw notFound();
    // 実績を確定済みの月の明細は消せない
    await assertActualsPeriodsEditable(db, [target.periodId]);

    if (target.chargeGroupId) {
      await db.financialRecord.updateMany({
        where: { chargeGroupId: target.chargeGroupId, id: { not: query.txnId } },
        data: { chargeGroupId: null },
      });
    }

    await db.financialRecord.delete({ where: { id: query.txnId, cardAccountId: id } });
    await invalidateActualsCaches(user.tenantId);
    await audit("delete_card_txn", `linked_account:${id}:${query.txnId}`);
    return NextResponse.json({ ok: true });
  },
});
