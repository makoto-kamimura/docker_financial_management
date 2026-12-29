// 決算書の印刷（/closing/print）の損益計算書の行（純関数）。
//
// 青色申告決算書（一般用）の 1 ページ目の順に並べ、合計の欄には様式の番号を付ける。様式に書き写せるよう、
// 期末の棚卸高は（帳簿ではマイナスの原価だが）様式と同じくプラスの額で書き、小計から引く形にする。
// 収支内訳書（白色申告）は欄の番号が違うので付けない。
import { CLOSING_STOCK, OPENING_STOCK } from "@/lib/accounting/book-postings";

export type StatementAccount = {
  key: string;
  code: string;
  name: string;
  total: number;
  deductible?: number;
  businessRate?: number;
};

export type StatementInput = {
  revenue: StatementAccount[];
  cogs: StatementAccount[];
  expenses: StatementAccount[];
  /** 実際に引ける青色申告特別控除。収支内訳書なら null */
  blueReturnDeduction: number | null;
};

export type StatementLine = {
  kind: "section" | "account" | "total" | "result";
  /** 様式の欄の番号（青色申告決算書だけ） */
  no?: string;
  code?: string;
  label: string;
  amount?: number;
  /** 按分の割合（100% 未満のときだけ） */
  rate?: number;
};

const sum = (rows: StatementAccount[], of: (a: StatementAccount) => number) =>
  rows.reduce((s, a) => s + of(a), 0);

export function incomeStatementLines(input: StatementInput): StatementLine[] {
  const blue = input.blueReturnDeduction !== null;
  const no = (value: string) => (blue ? { no: value } : {});
  const stock = (key: string) => input.cogs.filter((a) => a.key === key);
  const opening = sum(stock(OPENING_STOCK.key), (a) => a.total);
  // 帳簿ではマイナスの原価。0 のときに -0 にしない
  const closing = 0 - sum(stock(CLOSING_STOCK.key), (a) => a.total);
  const purchases = input.cogs.filter(
    (a) => a.key !== OPENING_STOCK.key && a.key !== CLOSING_STOCK.key,
  );
  const purchaseTotal = sum(purchases, (a) => a.total);

  const revenueTotal = sum(input.revenue, (a) => a.total);
  const cogs = opening + purchaseTotal - closing;
  const gross = revenueTotal - cogs;
  const cost = (a: StatementAccount) => a.deductible ?? a.total;
  const expenseTotal = sum(input.expenses, cost);
  const income = gross - expenseTotal;

  const accounts = (rows: StatementAccount[], of: (a: StatementAccount) => number) =>
    rows.map(
      (a): StatementLine => ({
        kind: "account",
        code: a.code,
        label: a.name,
        amount: of(a),
        ...(a.businessRate !== undefined && a.businessRate < 100 ? { rate: a.businessRate } : {}),
      }),
    );

  return [
    { kind: "section", label: "売上（収入）金額" },
    ...accounts(input.revenue, (a) => a.total),
    { kind: "total", ...no("①"), label: "売上（収入）金額の計", amount: revenueTotal },
    { kind: "section", label: "売上原価" },
    { kind: "total", ...no("②"), label: "期首商品棚卸高", amount: opening },
    ...accounts(purchases, (a) => a.total),
    { kind: "total", ...no("③"), label: "仕入金額の計", amount: purchaseTotal },
    { kind: "total", ...no("④"), label: "小計", amount: opening + purchaseTotal },
    { kind: "total", ...no("⑤"), label: "期末商品棚卸高", amount: closing },
    { kind: "total", ...no("⑥"), label: "差引原価", amount: cogs },
    { kind: "result", ...no("⑦"), label: "差引金額（売上 − 差引原価）", amount: gross },
    { kind: "section", label: "経費" },
    ...accounts(input.expenses, cost),
    { kind: "total", ...no("㉜"), label: "経費の計", amount: expenseTotal },
    ...(blue
      ? ([
          { kind: "total", no: "㉝", label: "差引金額", amount: income },
          { kind: "result", no: "㊸", label: "青色申告特別控除前の所得金額", amount: income },
          {
            kind: "total",
            no: "㊹",
            label: "青色申告特別控除額",
            amount: input.blueReturnDeduction!,
          },
          {
            kind: "result",
            no: "㊺",
            label: "所得金額",
            amount: income - input.blueReturnDeduction!,
          },
        ] satisfies StatementLine[])
      : ([{ kind: "result", label: "所得金額", amount: income }] satisfies StatementLine[])),
  ];
}
