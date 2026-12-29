import { describe, expect, it } from "vitest";
import type { AutoEntryInput } from "./auto-journal";
import { bookNotices, type NoticeInput } from "./book-notices";

const YEAR = 2030;
const bill = {
  id: 1,
  name: "A社",
  amount: 300,
  settledAmount: 300,
  issuedOn: "2030-04-01",
  settledOn: "2030-04-30" as string | null,
};
const sale: AutoEntryInput = {
  id: 1,
  date: "2030-05-02",
  description: "入金",
  account: { id: 1, code: "4000", name: "売上高", category: "REVENUE" },
  amount: 300,
  flow: 300,
  businessUse: true,
  businessRatio: 100,
  source: { type: "cash" },
  pairId: null,
};
const asset = {
  id: 1,
  name: "PC",
  category: "tangible",
  acquiredOn: new Date("2030-07-01"),
  acquiredYmd: "2030-07-01",
  acquisitionCost: 480_000,
  usefulLife: 4,
  method: "straight",
  disposedYmd: null,
  recorded: new Map<number, number>(),
};
const notices = (over: Partial<NoticeInput>) =>
  bookNotices({
    year: YEAR,
    bills: { receivable: [], payable: [] },
    entries: [],
    inventories: [],
    assets: [],
    bookedDepreciation: 0,
    ...over,
  });

describe("bookNotices", () => {
  it("何も無ければ空", () => {
    expect(notices({})).toEqual([]);
  });

  it("年末に未入金の売掛金を知らせる（翌年に入金したものも、年末の時点では未入金）", () => {
    const open = { ...bill, settledOn: null };
    const paidNextYear = { ...bill, id: 2, settledOn: "2031-01-31" };
    const [n, ...rest] = notices({ bills: { receivable: [open, paidNextYear], payable: [] } });
    expect(n).toContain("売掛金が 2 件（600 円）");
    expect(rest).toEqual([]);
  });

  it("入金を登録したのに、同じ額の売上の明細が無ければ知らせる", () => {
    const bills = { receivable: [bill], payable: [] };
    expect(notices({ bills, entries: [sale] })).toEqual([]);
    for (const entry of [
      { ...sale, date: "2030-06-30" }, // 日付が離れている
      { ...sale, businessUse: false }, // 事業利用でない
      { ...sale, flow: 200 }, // 額が違う
    ]) {
      expect(notices({ bills, entries: [entry] })[0]).toContain("A社 2030-04-30");
    }
    // 1 つの明細を、2 件の入金に使い回さない
    const twice = { receivable: [bill, { ...bill, id: 2, name: "B社" }], payable: [] };
    expect(notices({ bills: twice, entries: [sale] })[0]).toContain("B社");
  });

  it("償却を計上していない固定資産を知らせる", () => {
    expect(notices({ assets: [asset] })[0]).toContain("PC");
    expect(notices({ assets: [{ ...asset, acquiredYmd: "2031-01-01" }] })).toEqual([]);
  });

  it("償却の記録と帳簿の額が合わなければ知らせる", () => {
    const assets = [{ ...asset, recorded: new Map([[YEAR, 60_000]]) }];
    expect(notices({ assets, bookedDepreciation: 60_000 })).toEqual([]);
    expect(notices({ assets })[0]).toContain("60,000 円");
  });

  it("決算書に入らない棚卸（12 月 31 日でない・確定していない）を知らせる", () => {
    const at = (date: string, closed: boolean) => [{ name: "期末", date, closed }];
    expect(notices({ inventories: at("2030-12-31", true) })).toEqual([]);
    expect(notices({ inventories: at("2030-12-30", true) })[0]).toContain("期末");
    expect(notices({ inventories: at("2030-12-31", false) })[0]).toContain("期末");
    expect(notices({ inventories: at("2029-12-31", false) })).toEqual([]);
  });
});
