// 決算書（GET /api/closing/statements）の形。決算の画面と、印刷の画面 2 つで使う。

import type { DepreciationRow } from "@/lib/accounting/depreciation-schedule";

export type AccountRow = {
  /** 行の識別子。帳簿の中だけの科目（期首商品棚卸高など）は accountId を持たない */
  key: string;
  accountId: number | null;
  code: string;
  name: string;
  soleName?: string | null;
  corporateName?: string | null;
  category: string;
  total: number;
  businessRate?: number;
  deductible?: number;
};

/** 貸借対照表の行。opening は期首の残高（期首の欄が無い科目は null） */
export type SheetRow = AccountRow & { opening: number | null };

/** 青色申告決算書の形の貸借対照表。左が資産の部、右が負債・資本の部（個人事業主モードだけ） */
export type BalanceSheetView = {
  left: SheetRow[];
  right: SheetRow[];
  leftTotal: { opening: number; closing: number };
  rightTotal: { opening: number; closing: number };
};

export type Ratios = {
  currentRatio: number | null;
  equityRatio: number | null;
  roa: number | null;
  roe: number | null;
  grossProfitRate: number | null;
  operatingMargin: number | null;
};

export type Statements = {
  fiscalYear: number;
  pnl: {
    revenue: AccountRow[];
    revenueTotal: number;
    cogs: AccountRow[];
    cogsTotal: number;
    grossProfit: number;
    expenses: AccountRow[];
    expenseTotal: number;
    expenseDeductible: number;
    netIncome: number;
    /** 所得から引く青色申告特別控除（青色申告の個人事業主だけ） */
    blueReturnDeduction: number | null;
  };
  /** 減価償却費の計算（個人事業主モードだけ） */
  depreciation: DepreciationRow[];
  bs: {
    assets: AccountRow[];
    assetTotal: number;
    liabilities: AccountRow[];
    liabilityTotal: number;
    equity: number;
    sheet: BalanceSheetView | null;
    /** 決算を確定する前に確かめること */
    notices: string[];
  };
  ratios: Ratios;
  trialBalance: AccountRow[];
  /** purchase は、原価のうち期首・期末の棚卸高を除いた分 */
  monthly: Record<string, { revenue: number; cogs: number; purchase: number; expense: number }>;
  businessProfile: {
    tradeName: string | null;
    ownerName: string;
    blueReturn: boolean;
    taxationType: string;
    invoiceNumber: string | null;
    openedOn: string | null;
  } | null;
  closeStatus: { status: string; closedAt: string | null } | null;
};
