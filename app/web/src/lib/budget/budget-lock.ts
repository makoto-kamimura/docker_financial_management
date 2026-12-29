import type { TenantDbClient } from "@/lib/server/tenant-db";
import type { BudgetScope } from "@prisma/client";
import { conflict } from "@/lib/server/api-error";
import { assertYearOpen, closedThroughYear } from "@/lib/accounting/closing-lock";

// 確定済みの月の予算は書き換えさせない（予実対比の基準として固定するため）。
// 予算を書き込むルート（登録・変更・削除・カレンダーの登録・配分の反映）から呼ぶ。
// 予算の確定は範囲（家庭 / 事業）ごと。事業の予算を確定しても、家庭の予算は変えられる。

export const BUDGET_LOCKED_MESSAGE =
  "この月の予算は確定済みのため変更できません。変更するには、予算管理の「予算の確定」で確定を解除してください";

export async function isBudgetPeriodConfirmed(
  db: Pick<TenantDbClient, "budgetConfirmation">,
  periodId: number,
  scope: BudgetScope,
): Promise<boolean> {
  const row = await db.budgetConfirmation.findUnique({
    where: { periodId_scope: { periodId, scope } },
  });
  return row !== null;
}

/** 確定済みの月なら 409 を throw する */
export async function assertBudgetPeriodEditable(
  db: Pick<TenantDbClient, "budgetConfirmation">,
  periodId: number,
  scope: BudgetScope,
  label?: string,
): Promise<void> {
  if (await isBudgetPeriodConfirmed(db, periodId, scope)) {
    throw conflict(label ? `${label}: ${BUDGET_LOCKED_MESSAGE}` : BUDGET_LOCKED_MESSAGE);
  }
}

/** 指定年度の確定済みの月（1〜12） */
export async function confirmedBudgetMonths(
  db: Pick<TenantDbClient, "budgetConfirmation">,
  year: number,
  scope: BudgetScope,
): Promise<{ month: number; confirmedAt: Date }[]> {
  const rows = await db.budgetConfirmation.findMany({
    where: { period: { fiscalYear: year }, scope },
    select: { confirmedAt: true, period: { select: { month: true } } },
    orderBy: { period: { month: "asc" } },
  });
  return rows.map((r) => ({ month: r.period.month, confirmedAt: r.confirmedAt }));
}

// ── 実績の確定 ──────────────────────────────────────────────
// 確定済みの月の実績（financial_records）は書き換えさせない（予実対比の実績側を固定するため）。
// 実績を書く経路（明細の登録・削除・科目の変更・振替やチャージの紐付け・仕訳の連動・債権債務の計上・
// 減価償却・棚卸）から呼ぶ。明細は科目を付けるとそのまま実績になるため、確定済みの月の明細は変えられない
// （CSV・自動取得の取り込みでは、確定済みの月の行を飛ばす）。
// 決算を確定した年度（とそれより前の年度）の月も、同じところで同じように止める（lib/accounting/closing-lock.ts）。

export const ACTUALS_LOCKED_MESSAGE =
  "この月の実績は確定済みのため変更できません。変更するには、実績管理の「実績の確定」で確定を解除してください";

type ActualsLockDb = Pick<TenantDbClient, "actualsConfirmation" | "fiscalYear" | "period">;

/** 変えられない月の periodId（渡したもののうち）。実績を確定済みの月と、決算を確定した年度までの月 */
export async function lockedActualsPeriodIds(
  db: ActualsLockDb,
  periodIds: number[],
): Promise<Set<number>> {
  const ids = [...new Set(periodIds)];
  if (ids.length === 0) return new Set();
  const rows = await db.actualsConfirmation.findMany({
    where: { periodId: { in: ids } },
    select: { periodId: true },
  });
  const locked = new Set(rows.map((r) => r.periodId));
  const closed = await closedThroughYear(db);
  if (closed !== null) {
    const periods = await db.period.findMany({
      where: { id: { in: ids }, fiscalYear: { lte: closed } },
      select: { id: true },
    });
    for (const p of periods) locked.add(p.id);
  }
  return locked;
}

/** 変えられる月だけに絞る条件（明細の period に付ける）。候補を探すときに使う */
export async function editableActualsPeriod(db: Pick<TenantDbClient, "fiscalYear">) {
  const closed = await closedThroughYear(db);
  return {
    actualsConfirmation: { is: null },
    ...(closed === null ? {} : { fiscalYear: { gt: closed } }),
  };
}

/** どれか 1 つでも、決算を確定した年度の月か、実績を確定済みの月なら 409 を throw する */
export async function assertActualsPeriodsEditable(
  db: ActualsLockDb,
  periodIds: number[],
): Promise<void> {
  if ((await lockedActualsPeriodIds(db, periodIds)).size === 0) return;
  const oldest = await db.period.findFirst({
    where: { id: { in: periodIds } },
    orderBy: { fiscalYear: "asc" },
    select: { fiscalYear: true },
  });
  if (oldest) await assertYearOpen(db, oldest.fiscalYear);
  throw conflict(ACTUALS_LOCKED_MESSAGE);
}

/** 日付の年度の決算か、その月の実績が確定済みなら 409 を throw する */
export async function assertActualsDateEditable(
  db: Pick<TenantDbClient, "period" | "fiscalYear">,
  tenantId: number,
  date: Date,
): Promise<void> {
  await assertYearOpen(db, date.getFullYear());
  const period = await db.period.findUnique({
    where: {
      tenantId_fiscalYear_month: {
        tenantId,
        fiscalYear: date.getFullYear(),
        month: date.getMonth() + 1,
      },
    },
    select: { actualsConfirmation: { select: { id: true } } },
  });
  if (period?.actualsConfirmation) throw conflict(ACTUALS_LOCKED_MESSAGE);
}
