import { NextResponse } from "next/server";
import { withApi } from "@/lib/server/api-handler";
import { notFound } from "@/lib/server/api-error";
import { invalidateClosingCaches } from "@/lib/server/closing-cache";
import { assertYearOpen } from "@/lib/accounting/closing-lock";
import {
  deleteFinancialRecordsForJournalEntry,
  JOURNAL_DETAILS_INCLUDE,
} from "@/lib/accounting/journal";

// GET /api/journals/[id] … 仕訳 1 件の取得
export const GET = withApi({
  role: "viewer",
  handler: async ({ user, db, id }) => {
    const entry = await db.journalEntry.findUnique({
      where: { id, tenantId: user.tenantId },
      include: JOURNAL_DETAILS_INCLUDE,
    });
    if (!entry) throw notFound();
    return NextResponse.json({ data: entry });
  },
});

// DELETE /api/journals/[id] … 仕訳の削除（editor 以上）
export const DELETE = withApi({
  role: "editor",
  handler: async ({ user, db, id }) => {
    const entry = await db.journalEntry.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!entry) throw notFound();
    await assertYearOpen(db, entry.transactionDate.getFullYear());

    // D-5a: 同期済み FinancialRecord 行を先に削除してから仕訳を削除する（孤立行を防ぐ）
    await db.$transaction(async (tx) => {
      await deleteFinancialRecordsForJournalEntry(tx, id);
      await tx.journalEntry.delete({ where: { id } });
    });
    await invalidateClosingCaches(user.tenantId, entry.transactionDate.getFullYear());
    return NextResponse.json({ ok: true });
  },
});
