import { describe, expect, it } from "vitest";
import type { BookAccount } from "./auto-journal";
import {
  billPostings,
  depreciatedBefore,
  fixedAssetPostings,
  inventoryPostings,
  loanPostings,
  plAdjustments,
  type BookFixedAsset,
  type BookLoan,
  type YearPostings,
} from "./book-postings";

const account = (code: string, name: string, category: BookAccount["category"]): BookAccount => ({
  key: `acct:${code}`,
  code,
  name,
  category,
  sub: null,
});
const ar = account("1300", "売掛金", "ASSET");
const sales = account("4000", "売上高", "REVENUE");
const ap = account("3000", "買掛金", "LIABILITY");
const purchase = account("5000", "仕入高", "COGS");
const stock = account("1400", "棚卸資産", "ASSET");
const accumulated = account("2400", "減価償却累計額", "ASSET");

/** 仕訳を「日付 科目名 借/貸 額」で並べる */
const linesOf = (y: YearPostings) =>
  y.postings.flatMap((p) =>
    p.lines.map(
      (l) => `${p.date} ${l.account.name} ${l.side === "debit" ? "借" : "貸"} ${l.amount}`,
    ),
  );
const carriedOf = (y: YearPostings) => y.carried.map((c) => [c.account.name, c.balance]);

describe("billPostings", () => {
  const bill = {
    id: 1,
    name: "A社",
    amount: 300,
    issuedOn: "2030-11-30",
    settledOn: "2031-01-31",
  };
  const receivable = (year: number) =>
    billPostings([bill], "receivable", { bill: ar, counter: sales }, year);

  it("請求した年は売上を立て、入金した年は前年の残高を繰り越して戻す", () => {
    expect(linesOf(receivable(2030))).toEqual([
      "2030-11-30 売掛金 借 300",
      "2030-11-30 売上高 貸 300",
    ]);
    expect(carriedOf(receivable(2030))).toEqual([["売掛金", 0]]);
    expect(linesOf(receivable(2031))).toEqual([
      "2031-01-31 売上高 借 300",
      "2031-01-31 売掛金 貸 300",
    ]);
    expect(carriedOf(receivable(2031))).toEqual([["売掛金", 300]]);
    expect(linesOf(receivable(2032))).toEqual([]);
    expect(carriedOf(receivable(2032))).toEqual([["売掛金", 0]]);
  });

  it("買掛金は貸借が逆", () => {
    const y = billPostings(
      [{ ...bill, settledOn: null }],
      "payable",
      { bill: ap, counter: purchase },
      2030,
    );
    expect(linesOf(y)).toEqual(["2030-11-30 買掛金 貸 300", "2030-11-30 仕入高 借 300"]);
  });

  it("請求より前の年に入金を受けたら、請求するまで売掛金はマイナス（前受け）", () => {
    const early = { ...bill, issuedOn: "2031-01-10", settledOn: "2030-12-25" };
    const y = (year: number) =>
      billPostings([early], "receivable", { bill: ar, counter: sales }, year);
    expect(linesOf(y(2030))).toEqual(["2030-12-25 売上高 借 300", "2030-12-25 売掛金 貸 300"]);
    expect(carriedOf(y(2031))).toEqual([["売掛金", -300]]);
  });

  it("損益に足す額は、請求した月にプラス、入金した月にマイナス", () => {
    const month = (year: number) =>
      plAdjustments(receivable(year).postings).map((a) => [a.account.name, a.month, a.amount]);
    expect(month(2030)).toEqual([["売上高", 11, 300]]);
    expect(month(2031)).toEqual([["売上高", 1, -300]]);
  });
});

describe("inventoryPostings", () => {
  const inventories = [
    { id: 1, name: "前年", date: "2029-12-31", amount: 100 },
    { id: 2, name: "中間", date: "2030-06-30", amount: 999 },
    { id: 3, name: "商品", date: "2030-12-31", amount: 70 },
    { id: 4, name: "材料", date: "2030-12-31", amount: 80 },
  ];

  it("前年の 12 月 31 日が期首、その年の 12 月 31 日が期末。ほかの日付の棚卸は使わない", () => {
    const y = inventoryPostings(inventories, stock, 2030);
    expect(carriedOf(y)).toEqual([["棚卸資産", 100]]);
    expect(linesOf(y)).toEqual([
      "2030-01-01 期首商品棚卸高 借 100",
      "2030-01-01 棚卸資産 貸 100",
      "2030-12-31 棚卸資産 借 70",
      "2030-12-31 期末商品棚卸高 貸 70",
      "2030-12-31 棚卸資産 借 80",
      "2030-12-31 期末商品棚卸高 貸 80",
    ]);
    // 売上原価は 期首 − 期末
    expect(plAdjustments(y.postings).reduce((s, a) => s + a.amount, 0)).toBe(-50);
  });
});

describe("fixedAssetPostings", () => {
  const asset = (over: Partial<BookFixedAsset> = {}): BookFixedAsset => ({
    id: 1,
    name: "PC",
    category: "tangible",
    acquiredOn: new Date("2029-07-01"),
    acquiredYmd: "2029-07-01",
    acquisitionCost: 480_000,
    usefulLife: 4,
    method: "straight",
    disposedYmd: null,
    recorded: new Map(),
    ...over,
  });

  it("取得した年は取得額を資産に立て、翌年からは取得額と償却の累計を繰り越す", () => {
    expect(linesOf(fixedAssetPostings([asset()], accumulated, 2029))).toEqual([
      "2029-07-01 有形固定資産 借 480000",
    ]);
    const next = fixedAssetPostings([asset()], accumulated, 2030);
    expect(next.postings).toEqual([]);
    expect(carriedOf(next)).toEqual([
      ["有形固定資産", 480_000],
      ["減価償却累計額", -60_000],
    ]);
    expect(fixedAssetPostings([asset()], accumulated, 2028)).toEqual({ postings: [], carried: [] });
  });

  it("償却の累計は、計上した年はその額、計上していない年は計算した額", () => {
    expect(depreciatedBefore(asset(), 2031)).toBe(60_000 + 120_000);
    expect(depreciatedBefore(asset({ recorded: new Map([[2029, 108_000]]) }), 2031)).toBe(228_000);
    // 償却率の表で計算できない古い資産は、計上した額だけ
    const old = asset({
      acquiredOn: new Date("2005-04-01"),
      acquiredYmd: "2005-04-01",
      recorded: new Map([[2030, 5_000]]),
    });
    expect(depreciatedBefore(old, 2031)).toBe(5_000);
  });

  it("除却・売却した年は資産と累計額を消し、翌年は繰り越さない", () => {
    const sold = asset({ disposedYmd: "2030-09-30", recorded: new Map([[2029, 60_000]]) });
    expect(linesOf(fixedAssetPostings([sold], accumulated, 2030))).toEqual([
      "2030-09-30 減価償却累計額 借 60000",
      "2030-09-30 有形固定資産 貸 480000",
    ]);
    expect(fixedAssetPostings([sold], accumulated, 2031)).toEqual({ postings: [], carried: [] });
  });
});

describe("loanPostings", () => {
  const loan: BookLoan = {
    id: 1,
    lender: "銀行",
    amount: 500,
    borrowedOn: "2030-06-01",
    opening: 0,
    closing: 450,
    closingOn: "2030-12-31",
    repayments: [
      { date: "2030-12-25", principal: 50 },
      { date: "2031-12-25", principal: 100 },
    ],
  };

  it("借りた年は負債を立て、返済の記録のとおりに減らす", () => {
    expect(linesOf(loanPostings([loan], 2030))).toEqual([
      "2030-06-01 借入金 貸 500",
      "2030-12-25 借入金 借 50",
    ]);
  });

  it("返済の記録が無ければ、残高の差を 1 本にまとめる", () => {
    const y = loanPostings(
      [{ ...loan, opening: 450, closing: 330, closingOn: "2031-12-31", repayments: [] }],
      2031,
    );
    expect(carriedOf(y)).toEqual([["借入金", 450]]);
    expect(linesOf(y)).toEqual(["2031-12-31 借入金 借 120"]);
  });
});
