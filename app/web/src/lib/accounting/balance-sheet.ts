// 個人事業主モードの貸借対照表。帳簿（auto-journal.ts）の残高から作る（純関数）。
//
// 形は青色申告決算書の貸借対照表と同じ。期首（1 月 1 日）と期末（12 月 31 日）を並べ、
//   資産の部: 資産 ＋ 事業主貸
//   負債・資本の部: 負債 ＋ 事業主借 ＋ 元入金 ＋ 青色申告特別控除前の所得金額
// の合計が一致する。事業主貸・事業主借・所得は年度の中で生じるものなので、期首の欄は無い（null）。
// 期末の元入金は期首と同じ額で、翌年の期首の元入金は、期首の資産 − 負債になる。

import { buildLedgers, type AutoBook, type BookAccount } from "@/lib/accounting/auto-journal";

export type BalanceSheetRow = {
  key: string;
  code: string;
  /** 補助科目（口座・資産の名前など）は括弧で付ける */
  name: string;
  category: BookAccount["category"];
  /** 期首の残高。期首の欄が無い科目は null */
  opening: number | null;
  /** 期末の残高 */
  closing: number;
};

export type BalanceSheet = {
  /** 事業主貸を除く資産と負債 */
  assets: BalanceSheetRow[];
  liabilities: BalanceSheetRow[];
  /** 貸借対照表の左（資産の部）と右（負債・資本の部）に並べる行 */
  left: BalanceSheetRow[];
  right: BalanceSheetRow[];
  leftTotal: { opening: number; closing: number };
  rightTotal: { opening: number; closing: number };
};

const yenRound = (v: number) => Math.round(v * 100) / 100;

const totalOf = (rows: BalanceSheetRow[]) => ({
  opening: yenRound(rows.reduce((s, r) => s + (r.opening ?? 0), 0)),
  closing: yenRound(rows.reduce((s, r) => s + r.closing, 0)),
});

export const bookAccountName = (a: Pick<BookAccount, "name" | "sub">) =>
  a.sub ? `${a.name}（${a.sub}）` : a.name;

export function buildBalanceSheet(book: AutoBook): BalanceSheet {
  const ledgers = buildLedgers(book);
  const openings = new Map(
    buildLedgers({ ...book, journals: book.journals.filter((j) => j.source === "opening") }).map(
      (l) => [l.account.key, l.balance],
    ),
  );
  const balanceOf = (key: string) => ledgers.find((l) => l.account.key === key)?.balance ?? 0;
  const ownerKeys = new Set(Object.values(book.owner));

  const rowsOf = (...categories: BookAccount["category"][]): BalanceSheetRow[] =>
    ledgers
      .filter((l) => categories.includes(l.account.category) && !ownerKeys.has(l.account.key))
      .map((l) => ({
        key: l.account.key,
        code: l.account.code,
        name: bookAccountName(l.account),
        category: l.account.category,
        opening: yenRound(openings.get(l.account.key) ?? 0),
        closing: yenRound(l.balance),
      }))
      .filter((r) => r.opening !== 0 || r.closing !== 0);

  const ownerRow = (
    key: string,
    code: string,
    name: string,
    closing: number,
    opening: number | null = null,
  ): BalanceSheetRow => ({ key, code, name, category: "CAPITAL", opening, closing });

  const pl = (category: BookAccount["category"]) =>
    ledgers.filter((l) => l.account.category === category).reduce((s, l) => s + l.balance, 0);
  const income = yenRound(pl("REVENUE") - pl("COGS") - pl("EXPENSE"));

  const assets = rowsOf("ASSET");
  const liabilities = rowsOf("LIABILITY");
  const { draw, contribution, capital } = book.owner;
  const code = (key: string) => book.accounts.get(key)?.code ?? "";
  // 事業主貸は、科目の区分が何でも借方の残高として左に出す
  const left = [
    ...assets,
    {
      ...ownerRow(draw, code(draw), "事業主貸", yenRound(balanceOf(draw))),
      category: "ASSET" as const,
    },
  ];
  const right = [
    ...liabilities,
    ownerRow(contribution, code(contribution), "事業主借", yenRound(balanceOf(contribution))),
    ownerRow(
      capital,
      code(capital),
      "元入金",
      yenRound(balanceOf(capital)),
      yenRound(openings.get(capital) ?? 0),
    ),
    // 損益でも資産・負債でもない区分（貯蓄など）の科目は、所得に入らないので分けて出す
    ...rowsOf("CAPITAL", "PROFIT", "OTHER"),
    ownerRow("income", "", "青色申告特別控除前の所得金額", income),
  ];
  return {
    assets,
    liabilities,
    left,
    right,
    leftTotal: totalOf(left),
    rightTotal: totalOf(right),
  };
}
