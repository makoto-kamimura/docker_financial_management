import { describe, expect, it } from "vitest";
import type { BookFixedAsset } from "./book-postings";
import { depreciationSchedule } from "./depreciation-schedule";

const asset = (o: Partial<BookFixedAsset> & { acquiredYmd: string }): BookFixedAsset => ({
  id: 1,
  name: "PC",
  category: "tangible",
  acquiredOn: new Date(o.acquiredYmd),
  acquisitionCost: 480_000,
  usefulLife: 4,
  method: "straight",
  disposedYmd: null,
  recorded: new Map(),
  ...o,
});

describe("depreciationSchedule", () => {
  it("計上した償却費と、計算の途中の値・未償却残高を出す", () => {
    const pc = asset({ acquiredYmd: "2024-07-01", recorded: new Map([[2024, 60_000]]) });
    expect(depreciationSchedule([pc], 2024)).toEqual([
      {
        id: 1,
        name: "PC",
        acquiredOn: "2024-07-01",
        acquisitionCost: 480_000,
        guarantee: null,
        base: 480_000,
        method: "straight",
        usefulLife: 4,
        rate: 0.25,
        months: 6,
        amount: 60_000,
        closing: 420_000,
        disposedOn: null,
      },
    ]);
  });

  it("計上していない年は償却費を空欄にし、未償却残高は減らさない", () => {
    const pc = asset({ acquiredYmd: "2024-07-01", recorded: new Map([[2024, 60_000]]) });
    expect(depreciationSchedule([pc], 2025)[0]).toMatchObject({
      months: 12,
      amount: null,
      closing: 420_000,
    });
  });

  it("定率法は、償却の基礎になる金額が前の年の未償却残高で、償却保証額を付ける", () => {
    const car = asset({
      acquiredYmd: "2024-01-10",
      acquisitionCost: 1_000_000,
      usefulLife: 10,
      method: "declining",
    });
    const [first] = depreciationSchedule([car], 2024);
    expect(first).toMatchObject({ base: 1_000_000, rate: 0.2, guarantee: 65_520 });
    expect(depreciationSchedule([car], 2025)[0]).toMatchObject({ base: 800_000, rate: 0.2 });
    // 7 年目（調整前の償却額が保証額を下回ってから）は、改定取得価額に改定償却率を掛ける
    const seventh = depreciationSchedule([car], 2030)[0];
    expect(seventh.rate).toBe(0.25);
    expect(seventh.base).toBe(262_144);
  });

  it("その年に持っていた資産だけを、取得の古い順に出す", () => {
    const rows = depreciationSchedule(
      [
        asset({ id: 1, name: "翌年に買う", acquiredYmd: "2026-01-01" }),
        asset({ id: 2, name: "新しい", acquiredYmd: "2025-03-01" }),
        asset({
          id: 3,
          name: "前の年に売った",
          acquiredYmd: "2020-01-01",
          disposedYmd: "2024-12-31",
        }),
        asset({
          id: 4,
          name: "本年に売った",
          acquiredYmd: "2021-01-01",
          disposedYmd: "2025-06-30",
        }),
      ],
      2025,
    );
    expect(rows.map((r) => [r.name, r.disposedOn, r.closing === null])).toEqual([
      ["本年に売った", "2025-06-30", true],
      ["新しい", null, false],
    ]);
  });

  it("計算できない資産（耐用年数が表に無いなど）は、計算の途中の値を空欄にする", () => {
    const odd = asset({
      acquiredYmd: "2024-01-01",
      usefulLife: 1,
      recorded: new Map([[2024, 100]]),
    });
    expect(depreciationSchedule([odd], 2024)[0]).toMatchObject({
      base: null,
      rate: null,
      months: null,
      amount: 100,
      closing: 479_900,
    });
  });
});
