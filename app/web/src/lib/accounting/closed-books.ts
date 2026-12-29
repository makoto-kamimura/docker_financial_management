import type { TenantDb, TenantDbClient } from "@/lib/server/tenant-db";
import { conflict } from "@/lib/server/api-error";
import type { AutoBook } from "@/lib/accounting/auto-journal";
import { loadBusinessBooks } from "@/lib/accounting/auto-journal-data";
import { closedBooksMessage } from "@/lib/accounting/closing-lock";

// 日付だけでは「確定した年の決算書が変わるか」が分からない変更のためのロック（closing-lock.ts）。
//
// 例: 確定した年に請求した売掛金でも、翌年の入金の登録は通し、金額の訂正は断る。口座の残高の差額・事業利用の
// 切り替え・借入の条件・固定資産の削除も、帳簿の期首や期末に効くかどうかは中身による。項目ごとに規則を書くと
// 帳簿の作り方とずれるので、変える前と後で帳簿を作って比べる。

/** 帳簿の中身のうち、決算書に出るもの（月・科目ごとの増減）を比べられる形にする。摘要や件数の違いは見ない */
export function bookFingerprint(book: AutoBook): string {
  const net = new Map<string, number>();
  for (const j of book.journals) {
    for (const l of j.lines) {
      const key = `${j.date.slice(0, 7)}|${l.key}|${book.accounts.get(l.key)?.category ?? ""}`;
      net.set(key, (net.get(key) ?? 0) + (l.side === "debit" ? l.amount : -l.amount));
    }
  }
  return [...net]
    .map(([key, amount]) => `${key}|${Math.round(amount * 100)}`)
    .filter((row) => !row.endsWith("|0"))
    .sort()
    .join("\n");
}

/**
 * change を 1 つのトランザクションで行い、決算を確定した年度の帳簿が変わるなら、取り消して 409 を throw する。
 * 確定した年度が無ければ、そのまま行う。
 */
export async function withClosedBooksKept<T>(
  db: TenantDb,
  tenantId: number,
  change: (tx: TenantDbClient) => Promise<T>,
): Promise<T> {
  const closed = await db.fiscalYear.findMany({
    where: { status: "closed" },
    orderBy: { year: "desc" },
    select: { year: true },
  });
  if (closed.length === 0) return db.$transaction(change);

  const fingerprint = async (tx: TenantDbClient, year: number) =>
    bookFingerprint((await loadBusinessBooks(tx, tenantId, year)).book);
  const before = new Map<number, string>();
  for (const { year } of closed) before.set(year, await fingerprint(db, year));
  return db.$transaction(
    async (tx) => {
      const result = await change(tx);
      for (const { year } of closed) {
        if ((await fingerprint(tx, year)) !== before.get(year)) {
          throw conflict(closedBooksMessage(year));
        }
      }
      return result;
    },
    { timeout: 30_000 },
  );
}
