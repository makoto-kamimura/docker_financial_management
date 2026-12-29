import type { TenantDbClient } from "@/lib/server/tenant-db";
import { conflict } from "@/lib/server/api-error";

// 決算を確定した年の記録を書き換えさせないためのロック（README「14.2 決算確定」）。
//
// 確定した年だけでなく、それより前の年も変えられない。前の年の明細や台帳が変わると、確定した年の期首の残高
// （貸借対照表）が変わるため。変えるときは、確定を取り消してから直す。
//
//   - 日付や期間で決まるもの（明細・仕訳・減価償却・棚卸）: assertYearOpen。明細の書き込みは、月の実績の確定と
//     一緒に lib/budget/budget-lock.ts で見る
//   - 日付だけでは決まらないもの（売掛金の金額・口座の差額・借入の条件など）: 変えた後の決算書が変わるかどうかで
//     判定する（closed-books.ts の withClosedBooksKept）

type FiscalYearDb = Pick<TenantDbClient, "fiscalYear">;

/** 決算を確定した年度のうち、最も新しいもの。無ければ null */
export async function closedThroughYear(db: FiscalYearDb): Promise<number | null> {
  const row = await db.fiscalYear.findFirst({
    where: { status: "closed" },
    orderBy: { year: "desc" },
    select: { year: true },
  });
  return row?.year ?? null;
}

const REOPEN = (year: number) =>
  `変更するには、決算処理で${year}年の決算の確定を取り消してください`;

/** 年度 year の記録を変えようとしたときの理由（closed は確定した最も新しい年度） */
export function closedYearMessage(closed: number, year: number): string {
  return year < closed
    ? `${closed}年の決算を確定しているため、それより前の${year}年の記録も変更できません。${REOPEN(closed)}`
    : `${closed}年の決算を確定しているため変更できません。${REOPEN(closed)}`;
}

/** 変えると、確定した年度の決算書が変わるときの理由 */
export function closedBooksMessage(year: number): string {
  return `この変更をすると、決算を確定した${year}年の決算書が変わるため、保存できません。${REOPEN(year)}`;
}

/** 年度 year の決算を確定している（それより後の年度を確定している）なら 409 を throw する */
export async function assertYearOpen(db: FiscalYearDb, year: number): Promise<void> {
  const closed = await closedThroughYear(db);
  if (closed !== null && year <= closed) throw conflict(closedYearMessage(closed, year));
}

/**
 * 年度 year の確定を取り消せるか。後の年度を確定したままだと、取り消してもその年の記録は変えられないので、
 * 新しい年度から順に取り消してもらう（409）。
 */
export async function assertReopenable(db: FiscalYearDb, year: number): Promise<void> {
  const closed = await closedThroughYear(db);
  if (closed !== null && closed > year) {
    throw conflict(
      `${closed}年の決算を確定しているため、${year}年の確定は取り消せません。先に${closed}年の確定を取り消してください`,
    );
  }
}
