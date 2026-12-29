import { NextResponse } from "next/server";
import { z } from "zod";
import { statementUrlInput } from "@/lib/shared/statement-links";
import { withApi } from "@/lib/server/api-handler";
import { notFound, conflict } from "@/lib/server/api-error";
import { requireAccountByCode } from "@/lib/accounting/period";
import { invalidateCache } from "@/lib/server/redis";
import { withClosedBooksKept } from "@/lib/accounting/closed-books";

const UpdateSchema = z.object({
  name: z.string().min(1).optional(),
  bankName: z.string().min(1).optional(),
  branchName: z.string().optional().nullable(),
  accountType: z.string().optional(),
  lastFour: z.string().max(4).optional().nullable(),
  accountCode: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
  // 明細を見る公式サイトの URL（空欄は既定に戻す）
  statementUrl: statementUrlInput,
  // 明細合計と実際の残高との差額（期首残高相当）。残高算出は lib/ledger/bank-balance.ts を参照
  balanceAdjustment: z.number().optional(),
  // 事業利用（個人事業主モードで出す）
  businessUse: z.boolean().optional(),
});

// PATCH /api/bank-accounts/[id] … 銀行口座の更新（editor 以上）
export const PATCH = withApi({
  role: "editor",
  schema: UpdateSchema,
  handler: async ({ user, db, id, body, audit }) => {
    const { tenantId } = user;
    const existing = await db.bankAccount.findUnique({ where: { id, tenantId } });
    if (!existing) throw notFound();

    const { accountCode, ...fields } = body;
    let accountId: number | null | undefined;
    if (accountCode === null || accountCode === "") {
      accountId = null;
    } else if (accountCode) {
      const acct = await requireAccountByCode(db, tenantId, accountCode);
      accountId = acct.id;
    }

    const account = await withClosedBooksKept(db, tenantId, (tx) =>
      tx.bankAccount.update({
        where: { id },
        data: {
          ...fields,
          ...(accountId !== undefined ? { accountId } : {}),
          // 差額を保存したら（0 円でも）確かめ済みにする
          ...(fields.balanceAdjustment !== undefined ? { balanceCheckedAt: new Date() } : {}),
        },
        include: { account: { select: { id: true, code: true, name: true, category: true } } },
      }),
    );
    await audit("update", `bank_account:${id}`);
    await invalidateCache(`assets:summary:${tenantId}:*`);
    return NextResponse.json({ data: account });
  },
});

// DELETE /api/bank-accounts/[id] … 銀行口座の削除（editor 以上）
// 入出金明細・資金移動ルールが紐付いている口座は履歴保全のため削除できない（409）
export const DELETE = withApi({
  role: "editor",
  handler: async ({ user, db, id, audit }) => {
    const { tenantId } = user;
    const existing = await db.bankAccount.findUnique({ where: { id, tenantId } });
    if (!existing) throw notFound();

    const [txnCount, transferCount] = await Promise.all([
      db.financialRecord.count({ where: { bankAccountId: id } }),
      db.transfer.count({
        where: { tenantId, OR: [{ fromAccountId: id }, { toAccountId: id }] },
      }),
    ]);
    if (txnCount > 0 || transferCount > 0) {
      throw conflict(
        "入出金明細または資金移動ルールが紐付いているため削除できません。先に明細・ルールを削除してください。",
      );
    }

    // 事業用の口座は、明細が無くても残高の差額が帳簿の期首に入っている
    await withClosedBooksKept(db, tenantId, (tx) => tx.bankAccount.delete({ where: { id } }));
    await audit("delete", `bank_account:${id}`);
    await invalidateCache(`assets:summary:${tenantId}:*`);
    return new NextResponse(null, { status: 204 });
  },
});
