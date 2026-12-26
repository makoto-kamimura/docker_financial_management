// 決算書（GET /api/closing/statements）の形。決算の画面と、印刷の画面 2 つで使う。

export type AccountRow = {
  accountId: number;
  code: string;
  name: string;
  soleName?: string | null;
  corporateName?: string | null;
  category: string;
  total: number;
  businessRate?: number;
  deductible?: number;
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
  };
  bs: {
    assets: AccountRow[];
    assetTotal: number;
    liabilities: AccountRow[];
    liabilityTotal: number;
    equity: number;
  };
  ratios: Ratios;
  trialBalance: AccountRow[];
  monthly: Record<string, { revenue: number; cogs: number; expense: number }>;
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
