import { describe, expect, it } from "vitest";
import {
  buildAutoBook,
  buildTrialBalance,
  carryJournals,
  type AutoBookInput,
  type AutoJournalInput,
  type MoneySource,
} from "./auto-journal";
import { buildBalanceSheet } from "./balance-sheet";

const bank: MoneySource = { type: "bank", id: 10, name: "事業口座", businessUse: true };
const deposit = { id: 1, code: "1100", name: "普通預金", category: "ASSET" };
const ar = { id: 2, code: "1300", name: "売掛金", category: "ASSET" };
const sales = { id: 3, code: "4000", name: "売上高", category: "REVENUE" };
const unpaid = { id: 4, code: "3100", name: "未払金", category: "LIABILITY" };
const savings = { id: 5, code: "9000", name: "積立", category: "PROFIT" };
const contribution = { id: 6, code: "3900", name: "事業主借", category: "LIABILITY" };

const entry = {
  id: 1,
  date: "2030-03-10",
  description: "明細",
  account: sales,
  amount: 50_000,
  flow: 50_000,
  businessUse: true,
  businessRatio: 100,
  source: bank,
  pairId: null,
};
const book = (over: Partial<AutoBookInput>) =>
  buildAutoBook({
    startDate: "2030-01-01",
    entries: [],
    records: [],
    journals: [],
    openings: [],
    own: {},
    ...over,
  });
const journal = (
  id: number,
  date: string,
  linked: boolean,
  [debit, credit]: [typeof ar, typeof ar],
  amount: number,
): AutoJournalInput => ({
  id,
  date,
  description: `仕訳${id}`,
  linked,
  lines: [
    { account: debit, side: "debit", amount },
    { account: credit, side: "credit", amount },
  ],
});
const rows = (side: { name: string; opening: number | null; closing: number }[]) =>
  side.map((r) => [r.name, r.opening, r.closing]);

describe("buildBalanceSheet", () => {
  it("期首の資産 − 負債が元入金になり、期末の左右の合計が一致する", () => {
    const b = book({
      openings: [{ source: bank, balance: 100_000 }],
      carried: [
        {
          account: { key: "acct:4", ...unpaid, category: "LIABILITY", sub: null },
          balance: 30_000,
        },
      ],
      entries: [
        entry,
        // 事業用の口座から出た家計の 20,000
        {
          ...entry,
          id: 2,
          account: null,
          amount: 0,
          flow: -20_000,
          businessUse: false,
          businessRatio: null,
        },
      ],
    });
    const bs = buildBalanceSheet(b);
    expect(rows(bs.left)).toEqual([
      ["普通預金（事業口座）", 100_000, 130_000],
      ["事業主貸", null, 20_000],
    ]);
    expect(rows(bs.right)).toEqual([
      ["未払金", 30_000, 30_000],
      ["事業主借", null, 0],
      ["元入金", 70_000, 70_000],
      ["青色申告特別控除前の所得金額", null, 50_000],
    ]);
    expect(bs.leftTotal).toEqual({ opening: 100_000, closing: 150_000 });
    expect(bs.rightTotal).toEqual(bs.leftTotal);
    expect(buildTrialBalance(b).income).toBe(50_000);
  });

  it("所得に入らない区分の科目があっても、左右の合計は一致する", () => {
    const bs = buildBalanceSheet(
      book({ entries: [{ ...entry, account: savings, amount: 10_000, flow: -10_000 }] }),
    );
    expect(rows(bs.right)).toContainEqual(["積立", 0, 10_000]);
    expect(bs.rightTotal.closing).toBe(bs.leftTotal.closing);
  });

  it("事業主借の科目があるときも、負債には入れない", () => {
    const bs = buildBalanceSheet(
      book({
        entries: [{ ...entry, businessUse: false, businessRatio: null }],
        own: { contribution },
      }),
    );
    expect(bs.liabilities).toEqual([]);
    expect(rows(bs.right)).toContainEqual(["事業主借", null, 50_000]);
  });
});

describe("carryJournals", () => {
  const accrual = journal(1, "2028-12-01", true, [ar, sales], 300);
  const settlement = journal(2, "2029-01-31", false, [deposit, ar], 300);

  it("資産・負債の科目だけを、自然な増加側を正にして繰り越す", () => {
    const carried = carryJournals(
      [accrual, journal(3, "2028-05-01", false, [deposit, unpaid], 80)],
      [],
    );
    expect(carried.map((c) => [c.account.key, c.balance])).toEqual([
      ["acct:2", 300],
      ["acct:1", 80],
      ["acct:4", 80],
    ]);
  });

  it("前の年の発生を消す入金は含め、発生の無い入金と、実績に入っていない損益の仕訳は含めない", () => {
    const balance = (js: AutoJournalInput[]) =>
      Object.fromEntries(carryJournals(js, []).map((c) => [c.account.name, c.balance]));
    expect(balance([accrual, settlement])).toEqual({ 売掛金: 0, 普通預金: 300 });
    expect(balance([settlement])).toEqual({});
    expect(balance([{ ...accrual, linked: false }])).toEqual({});
  });

  it("同じ科目・同じ額の実績がある仕訳は、帳簿と同じく当てて繰り越す（償却の累計額は台帳から）", () => {
    const depreciation = { id: 7, code: "7600", name: "減価償却費", category: "EXPENSE" };
    const accumulated = { id: 8, code: "2400", name: "減価償却累計額", category: "ASSET" };
    const journals = [
      journal(1, "2029-05-31", false, [depreciation, unpaid], 500),
      journal(2, "2029-12-31", false, [depreciation, accumulated], 60),
    ];
    const record = (id: number, date: string, amount: number) => ({
      id,
      date,
      account: depreciation,
      amount,
      journalEntryId: null,
    });
    const carried = carryJournals(journals, [
      record(1, "2029-05-31", 500),
      record(2, "2029-12-31", 60),
    ]);
    expect(carried.map((c) => [c.account.name, c.balance])).toEqual([["未払金", 500]]);
    // 別の年の実績には当てない
    expect(carryJournals(journals, [record(1, "2028-05-31", 500)])).toEqual([]);
  });

  it("繰り越した売掛金の入金は、翌年の帳簿に入る", () => {
    const b = book({
      journals: [{ ...settlement, date: "2030-01-31" }],
      carriedAccounts: carryJournals([accrual], []),
    });
    expect(b.skippedJournals).toEqual([]);
    const bs = buildBalanceSheet(b);
    expect(rows(bs.assets)).toEqual([
      ["普通預金", 0, 300],
      ["売掛金", 300, 0],
    ]);
  });
});
