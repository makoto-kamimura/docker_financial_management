import { invalidateCache } from "@/lib/server/redis";

// 決算書（GET /api/closing/statements）と総勘定元帳（GET /api/reports/general-ledger）のキャッシュを、
// テナントと年で消す。キーは各ルートの withCache と同じ形にそろえる（tenantId を必ず含める）。
// 仕訳を作る・消す操作（仕訳帳・売掛金と買掛金・インボイスの発行・減価償却・棚卸の確定）と、
// 決算の確定・取り消し・会計年度の変更から呼ぶ。決算書のキーは年のあとに範囲（household / business）が付く。
export async function invalidateClosingCaches(tenantId: number, year: number): Promise<void> {
  await invalidateCache(`closing:statements:${tenantId}:${year}:*`);
  await invalidateCache(`reports:ledger:${tenantId}:${year}:*`);
}

// 決算書のキャッシュを、テナントの全年で消す。
export async function invalidateStatementsCaches(tenantId: number): Promise<void> {
  await invalidateCache(`closing:statements:${tenantId}:*`);
}

// 明細（現金・銀行・カード）の登録・削除・科目や事業利用の変更・取り込みで、決算書のキャッシュを消す。
// 明細はどの年にも入りうるので、テナントの全年を消す。
export async function invalidateActualsCaches(tenantId: number): Promise<void> {
  await invalidateStatementsCaches(tenantId);
}
