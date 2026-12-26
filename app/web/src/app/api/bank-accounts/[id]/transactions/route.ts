import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { notFound } from "@/lib/server/api-error";
import { BANK, CARD, ENTRY_REFS_INCLUDE, toBankTxn } from "@/lib/ledger/ledger-entries";
import { assertActualsPeriodsEditable } from "@/lib/budget/budget-lock";
import { invalidateCache } from "@/lib/server/redis";
import { ManualTxnInput, readManualTxn, saveManualTxn } from "@/lib/ledger/manual-entry";
import { invalidateActualsCaches } from "@/lib/server/closing-cache";

const TxnSchema = ManualTxnInput.extend({
  balance: z.number().nullable().optional(),
});

// GET /api/bank-accounts/[id]/transactions … 入出金明細（直近 200 件）
export const GET = withApi({
  role: "viewer",
  handler: async ({ user, db, id }) => {
    const account = await db.bankAccount.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!account) throw notFound();

    // チャージ（デビット・プリペイド・電子マネーへの資金移動）の明細はチャージ先を表示し、
    // 科目を付けず、実績に入れない
    const txns = await db.financialRecord.findMany({
      where: { ...BANK, bankAccountId: id },
      orderBy: { date: "desc" },
      take: 200,
      include: ENTRY_REFS_INCLUDE,
    });
    return NextResponse.json({ data: txns.map(toBankTxn) });
  },
});

// POST /api/bank-accounts/[id]/transactions … 手動登録（JSON）。CSV は POST /api/imports
export const POST = withApi({
  role: "editor",
  handler: async ({ req, user, db, id, audit }) => {
    const account = await db.bankAccount.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!account) throw notFound("account not found");

    const body = await readManualTxn(req, TxnSchema);
    const saved = await saveManualTxn(
      db,
      user.tenantId,
      { kind: "BANK", accountId: id, businessUse: account.businessUse },
      body,
      { flow: body.amount, balance: body.balance ?? null },
    );

    await invalidateActualsCaches(user.tenantId);
    await audit("create_txn", `bank_account:${id}:${saved.id}`);
    await invalidateCache(`assets:summary:${user.tenantId}:*`);
    return NextResponse.json({ data: toBankTxn(saved) }, { status: 201 });
  },
});

// DELETE /api/bank-accounts/[id]/transactions?txnId= … 明細 1 件の削除
export const DELETE = withApi({
  role: "editor",
  querySchema: z.object({ txnId: z.coerce.number().int().positive() }),
  handler: async ({ user, db, id, query, audit }) => {
    const account = await db.bankAccount.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!account) throw notFound();

    // 口座間振替は 2 行で 1 件なので、片方を消したら対の行（相手口座側）も一緒に消す。
    // 片側だけ残すと相手口座の残高がずれるため。
    const target = await db.financialRecord.findFirst({
      where: { id: query.txnId, ...BANK, bankAccountId: id },
      select: { transferGroupId: true, chargeGroupId: true, periodId: true },
    });
    if (!target) throw notFound();
    // 実績を確定済みの月の明細は消せない（振替なら相手の行の月も見る）
    const pairPeriods = target.transferGroupId
      ? await db.financialRecord.findMany({
          where: { transferGroupId: target.transferGroupId, ...BANK },
          select: { periodId: true },
        })
      : [];
    await assertActualsPeriodsEditable(db, [
      target.periodId,
      ...pairPeriods.map((p) => p.periodId),
    ]);

    // チャージ先の明細と対にしていた場合、相手はチャージ先カードの明細で、この出金が消えても
    // それ自体は実在する記録なので消さない。紐付けだけ外して科目を付けられる状態に戻す。
    if (target.chargeGroupId) {
      await db.financialRecord.updateMany({
        where: { chargeGroupId: target.chargeGroupId, ...CARD },
        data: { chargeGroupId: null },
      });
    }

    if (target.transferGroupId) {
      await db.financialRecord.deleteMany({
        where: { transferGroupId: target.transferGroupId, ...BANK },
      });
    } else {
      await db.financialRecord.delete({ where: { id: query.txnId, bankAccountId: id } });
    }
    await invalidateActualsCaches(user.tenantId);
    await audit("delete_txn", `bank_account:${id}:${query.txnId}`);
    await invalidateCache(`assets:summary:${user.tenantId}:*`);
    return NextResponse.json({ ok: true });
  },
});
