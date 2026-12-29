import { describe, expect, it } from "vitest";
import { CLOSING_STOCK, OPENING_STOCK } from "./book-postings";
import { incomeStatementLines, type StatementAccount } from "./income-statement";

const row = (name: string, total: number, o: Partial<StatementAccount> = {}): StatementAccount => ({
  key: `acct:${name}`,
  code: "0000",
  name,
  total,
  ...o,
});
const input = {
  revenue: [row("売上高", 1_000_000), row("雑収入", 5_000)],
  cogs: [
    row("期首商品棚卸高", 100_000, { key: OPENING_STOCK.key }),
    row("仕入高", 400_000),
    row("期末商品棚卸高", -150_000, { key: CLOSING_STOCK.key }),
  ],
  expenses: [
    row("通信費", 60_000, { deductible: 30_000, businessRate: 50 }),
    row("消耗品費", 25_000, { deductible: 25_000, businessRate: 100 }),
  ],
};
/** 欄の番号 → 額 */
const byNo = (deduction: number | null) =>
  Object.fromEntries(
    incomeStatementLines({ ...input, blueReturnDeduction: deduction })
      .filter((l) => l.no)
      .map((l) => [l.no, l.amount]),
  );

describe("incomeStatementLines", () => {
  it("青色申告決算書の欄の順に、番号を付けて合計を出す", () => {
    expect(byNo(650_000 - 50_000)).toEqual({
      "①": 1_005_000,
      "②": 100_000,
      "③": 400_000,
      "④": 500_000,
      "⑤": 150_000, // 帳簿ではマイナスの原価。様式と同じくプラスで書く
      "⑥": 350_000,
      "⑦": 655_000,
      "㉜": 55_000, // 按分後
      "㉝": 600_000,
      "㊸": 600_000,
      "㊹": 600_000,
      "㊺": 0,
    });
  });

  it("経費は按分後の額で、100% 未満の科目に割合を付ける", () => {
    const lines = incomeStatementLines({ ...input, blueReturnDeduction: 0 });
    expect(lines.find((l) => l.label === "通信費")).toMatchObject({ amount: 30_000, rate: 50 });
    expect(lines.find((l) => l.label === "消耗品費")).not.toHaveProperty("rate");
  });

  it("赤字は所得がマイナスのまま。控除は 0 円で受け取る", () => {
    const lines = incomeStatementLines({
      revenue: [],
      cogs: [],
      expenses: input.expenses,
      blueReturnDeduction: 0,
    });
    expect(lines.at(-1)).toMatchObject({ no: "㊺", amount: -55_000 });
    // 棚卸が無いときの 0 は -0 にしない（「△0」にならないように）
    expect(Object.is(lines.find((l) => l.no === "⑤")!.amount, 0)).toBe(true);
  });

  it("収支内訳書（白色）は、番号と青色申告特別控除の行を出さない", () => {
    const lines = incomeStatementLines({ ...input, blueReturnDeduction: null });
    expect(byNo(null)).toEqual({});
    expect(lines.at(-1)).toMatchObject({ label: "所得金額", amount: 600_000 });
    expect(lines.some((l) => l.label.includes("青色"))).toBe(false);
  });
});
