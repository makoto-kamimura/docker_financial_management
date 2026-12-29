// 帳簿に台帳から入れる仕訳（book-postings.ts）の材料を DB から読む。
//
// 売掛金・買掛金・棚卸は、決算書のほか、e-Tax・税理士ポータル・控除ページの事業所得でも同じ額を足す
// （loadPlAdjustments）。どこでも同じ所得になるよう、実績の合計だけで所得を出さないこと。
import type { TenantDbClient } from "@/lib/server/tenant-db";
import { toYmd } from "@/lib/ledger/actuals-coverage";
import { loanBalanceAt } from "@/lib/assets/loan-balance";
import { bookAccountOf, type BookAccount } from "@/lib/accounting/auto-journal";
import {
  ACCUMULATED_DEPRECIATION_ACCOUNT_CODE,
  AP_ACCOUNT_CODE,
  AR_ACCOUNT_CODE,
  BUSINESS_ACCOUNTS_SEED,
} from "@/lib/accounting/business-accounts";
import type { SettledBill } from "@/lib/accounting/book-notices";
import {
  billPostings,
  fixedAssetPostings,
  inventoryPostings,
  loanPostings,
  mergePostings,
  plAdjustments,
  type BillDirection,
  type BookFixedAsset,
  type PlAdjustment,
  type YearPostings,
} from "@/lib/accounting/book-postings";

type SeedCode = (typeof BUSINESS_ACCOUNTS_SEED)[number]["code"];

/** 記帳に使う科目。科目が無いテナントでは、帳簿の中だけの科目として出す */
async function loadPostingAccounts(db: TenantDbClient, tenantId: number) {
  const rows = await db.account.findMany({
    where: { tenantId, code: { in: BUSINESS_ACCOUNTS_SEED.map((a) => a.code) } },
    select: { id: true, code: true, name: true, category: true },
  });
  return (code: SeedCode): BookAccount => {
    const seed = BUSINESS_ACCOUNTS_SEED.find((a) => a.code === code)!;
    const row = rows.find((r) => r.code === code);
    // 区分を変えてあると貸借の側が合わなくなるので、同じ区分のときだけ使う
    return row && row.category === seed.category
      ? bookAccountOf(row)
      : { key: `book:${code}`, code, name: seed.name, category: seed.category, sub: null };
  };
}

export type BookInventory = {
  id: number;
  name: string;
  date: string;
  amount: number;
  closed: boolean;
};

/** 売掛金・買掛金・棚卸（損益に影響する台帳） */
async function loadAccruals(db: TenantDbClient, tenantId: number, year: number) {
  const nextYear = new Date(year + 1, 0, 1);
  const [account, receivables, payables, inventories] = await Promise.all([
    loadPostingAccounts(db, tenantId),
    db.receivable.findMany({
      where: { tenantId, OR: [{ issueDate: { lt: nextYear } }, { paidOn: { lt: nextYear } }] },
      orderBy: { id: "asc" },
    }),
    db.payable.findMany({
      where: { tenantId, OR: [{ issueDate: { lt: nextYear } }, { paidOn: { lt: nextYear } }] },
      orderBy: { id: "asc" },
    }),
    db.inventory.findMany({
      where: { tenantId, inventoryDate: { gte: new Date(year - 1, 11, 31), lt: nextYear } },
      select: { id: true, name: true, inventoryDate: true, totalAmount: true, status: true },
      orderBy: { id: "asc" },
    }),
  ]);

  const toBill = (
    name: string,
    r: {
      id: number;
      amount: unknown;
      issueDate: Date;
      dueDate: Date;
      status: string;
      paidOn: Date | null;
      paidAmount: unknown;
    },
  ): SettledBill => ({
    id: r.id,
    name,
    amount: Number(r.amount),
    issuedOn: toYmd(r.issueDate),
    // 入金した日が無い古い行は、支払期限の日に入金したものとする
    settledOn: r.status === "paid" ? toYmd(r.paidOn ?? r.dueDate) : null,
    settledAmount: Number(r.paidAmount ?? r.amount),
  });
  const bills: Record<BillDirection, SettledBill[]> = {
    receivable: receivables.map((r) => toBill(r.customerName, r)),
    payable: payables.map((p) => toBill(p.supplierName, p)),
  };
  const stocks: BookInventory[] = inventories.map((i) => ({
    id: i.id,
    name: i.name,
    date: toYmd(i.inventoryDate),
    amount: Number(i.totalAmount),
    closed: i.status === "closed",
  }));

  const accruals = mergePostings([
    billPostings(
      bills.receivable,
      "receivable",
      { bill: account(AR_ACCOUNT_CODE), counter: account("4000") },
      year,
    ),
    billPostings(
      bills.payable,
      "payable",
      { bill: account(AP_ACCOUNT_CODE), counter: account("5000") },
      year,
    ),
    inventoryPostings(
      stocks.filter((s) => s.closed),
      account("1400"),
      year,
    ),
  ]);
  return { account, bills, stocks, accruals };
}

/** 実績に入っていない損益（請求した日に立てる売上・仕入と、期首と期末の棚卸高） */
export async function loadPlAdjustments(
  db: TenantDbClient,
  tenantId: number,
  year: number,
): Promise<PlAdjustment[]> {
  return plAdjustments((await loadAccruals(db, tenantId, year)).accruals.postings);
}

export type BookPostings = YearPostings & {
  adjustments: PlAdjustment[];
  bills: Record<BillDirection, SettledBill[]>;
  inventories: BookInventory[];
  assets: BookFixedAsset[];
};

export async function loadBookPostings(
  db: TenantDbClient,
  tenantId: number,
  year: number,
  now: Date = new Date(),
): Promise<BookPostings> {
  const yearEnd = new Date(year, 11, 31, 23, 59, 59);
  // 年の途中なら、今日までの返済で残高を出す（まだ来ていない返済は減らさない）
  const closingAt = now < yearEnd ? now : yearEnd;
  const [{ account, bills, stocks, accruals }, assetRows, loanRows] = await Promise.all([
    loadAccruals(db, tenantId, year),
    db.fixedAsset.findMany({
      where: { tenantId },
      include: { depreciations: { select: { fiscalYear: true, amount: true } } },
      orderBy: { id: "asc" },
    }),
    db.loan.findMany({
      where: { tenantId, businessUse: true, borrowedOn: { lte: closingAt } },
      include: { repayments: { select: { repaidOn: true, principal: true } } },
      orderBy: { id: "asc" },
    }),
  ]);

  const assets: BookFixedAsset[] = assetRows.map((a) => ({
    id: a.id,
    name: a.name,
    category: a.category,
    acquiredOn: a.acquiredOn,
    acquisitionCost: Number(a.acquisitionCost),
    usefulLife: a.usefulLife,
    method: a.method,
    acquiredYmd: toYmd(a.acquiredOn),
    disposedYmd: a.disposedOn ? toYmd(a.disposedOn) : null,
    recorded: new Map(a.depreciations.map((d) => [d.fiscalYear, Number(d.amount)])),
  }));

  const loans = loanRows.map((l) => ({
    id: l.id,
    lender: l.lenderName,
    amount: Number(l.amount),
    borrowedOn: toYmd(l.borrowedOn),
    opening: loanBalanceAt(l, new Date(year - 1, 11, 31, 23, 59, 59)),
    closing: loanBalanceAt(l, closingAt),
    closingOn: toYmd(closingAt),
    repayments: l.repayments.map((r) => ({
      date: toYmd(r.repaidOn),
      principal: Number(r.principal),
    })),
  }));

  return {
    ...mergePostings([
      accruals,
      fixedAssetPostings(assets, account(ACCUMULATED_DEPRECIATION_ACCOUNT_CODE), year),
      loanPostings(loans, year),
    ]),
    adjustments: plAdjustments(accruals.postings),
    bills,
    inventories: stocks,
    assets,
  };
}
