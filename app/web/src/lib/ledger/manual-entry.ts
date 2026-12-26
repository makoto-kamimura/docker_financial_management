import { z } from "zod";
import type { TenantDbClient } from "@/lib/server/tenant-db";
import { badRequest, CSV_MOVED_MESSAGE, gone } from "@/lib/server/api-error";
import { applyAutoOffset } from "@/lib/ledger/auto-offset";
import { BusinessInput, entryBusiness } from "@/lib/ledger/business-use";
import { createEntry, entryCategory, ENTRY_REFS_INCLUDE } from "@/lib/ledger/ledger-entries";

// 銀行・カードの明細の手動登録（POST /api/bank-accounts/[id]/transactions・/api/linked-accounts/[id]/transactions）で
// 共通の、入力の検査と保存。

// 事業利用・按分は省略可（省略すると、学習ルールが科目を決めたときはルールの事業利用、それ以外は事業利用なし）
export const ManualTxnInput = BusinessInput.extend({
  date: z.string().min(1),
  description: z.string().min(1),
  amount: z.number(),
  /** 科目。省略すると学習ルールで決め、null なら未割り当て（付けた明細はそのまま実績になる） */
  categoryAccountId: z.number().int().positive().nullable().optional(),
});

/** リクエストの本文を読む。明細の CSV は実績管理の取り込み（POST /api/imports）から入れる */
export async function readManualTxn<S extends typeof ManualTxnInput>(
  req: Request,
  schema: S,
): Promise<z.infer<S>> {
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) throw gone(CSV_MOVED_MESSAGE);
  const parsed = schema.safeParse(await req.json());
  if (!parsed.success) throw badRequest("date, description, amount は必須です");
  return parsed.data as z.infer<S>;
}

/** 明細を 1 件保存する。flow は明細の表の符号（+入金 / −出金） */
export async function saveManualTxn(
  db: TenantDbClient,
  tenantId: number,
  account: { kind: "BANK" | "CARD"; accountId: number; businessUse: boolean },
  body: z.infer<typeof ManualTxnInput>,
  { flow, balance }: { flow: number; balance?: number | null },
) {
  const category = await entryCategory(
    db,
    tenantId,
    body.categoryAccountId,
    body.description,
    flow,
  );
  const txn = await createEntry(
    db,
    tenantId,
    { kind: account.kind, accountId: account.accountId },
    {
      date: new Date(body.date),
      description: body.description,
      flow,
      balance,
      source: "MANUAL",
      category,
      business: await entryBusiness(db, body, category, account.businessUse),
    },
  );
  // 同じ日・同じ金額の対になる明細が 1 組だけあれば、振替・チャージの組にする
  await applyAutoOffset(db, [txn.date!]);
  return db.financialRecord.findUniqueOrThrow({
    where: { id: txn.id },
    include: ENTRY_REFS_INCLUDE,
  });
}
