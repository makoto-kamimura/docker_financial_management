import { describe, expect, it } from "vitest";
import {
  depreciationForYear,
  depreciationUnsupportedReason,
  type DepreciableAsset,
} from "@/lib/accounting/depreciation";
import { depreciationRate } from "@/lib/accounting/depreciation-rates";

const asset = (o: Partial<DepreciableAsset> = {}): DepreciableAsset => ({
  acquiredOn: new Date("2025-01-10"),
  acquisitionCost: 1_000_000,
  usefulLife: 10,
  method: "straight",
  ...o,
});
const amounts = (a: DepreciableAsset, from: number, count: number) =>
  Array.from({ length: count }, (_, i) => depreciationForYear(a, from + i)!.amount);

describe("償却率の表", () => {
  it("耐用年数 2〜100 年がそろい、定額法は 1/n の切り上げ、定率法は 2/n の四捨五入になっている", () => {
    for (let n = 2; n <= 100; n++) {
      const r = depreciationRate(n)!;
      expect(r.straight, `定額法 ${n} 年`).toBe(Math.ceil(1000 / n));
      expect(r.declining, `定率法 ${n} 年`).toBe(Math.round(2000 / n));
      expect(r.revised === null, `改定償却率 ${n} 年`).toBe(n === 2);
      expect(r.guarantee === null, `保証率 ${n} 年`).toBe(n === 2);
    }
    expect(depreciationRate(1)).toBeNull();
    expect(depreciationRate(101)).toBeNull();
  });
});

describe("定額法", () => {
  it("取得した年は、取得した月から 12 月までの月割りにする", () => {
    const pc = asset({
      acquiredOn: new Date("2025-07-01"),
      acquisitionCost: 480_000,
      usefulLife: 4,
    });
    expect(depreciationForYear(pc, 2025)).toMatchObject({
      amount: 60_000,
      months: 6,
      closing: 420_000,
    });
    expect(depreciationForYear(pc, 2026)).toMatchObject({
      amount: 120_000,
      months: 12,
      closing: 300_000,
    });
  });

  it("月の途中・12 月 31 日の取得も 1 か月に数える", () => {
    expect(depreciationForYear(asset({ acquiredOn: new Date("2025-12-31") }), 2025)!.months).toBe(
      1,
    );
  });

  it("帳簿価額が 1 円になるまで償却し、そのあとの年は 0 円", () => {
    const a = asset({ acquisitionCost: 300_000, usefulLife: 3 });
    // 300,000 × 0.334 = 100,200
    expect(amounts(a, 2025, 5)).toEqual([100_200, 100_200, 99_599, 0, 0]);
    expect(depreciationForYear(a, 2027)!.closing).toBe(1);
    expect(depreciationForYear(a, 9_999_999)!.amount).toBe(0);
  });

  it("円未満は切り捨てる", () => {
    // 72,000 × 0.334 × 9/12 = 18,036
    const a = asset({
      acquiredOn: new Date("2025-04-01"),
      acquisitionCost: 72_001,
      usefulLife: 3,
    });
    expect(depreciationForYear(a, 2025)!.amount).toBe(18_036);
  });
});

describe("定率法（200%）", () => {
  it("償却保証額を下回った年から、改定償却率で同じ額にする", () => {
    // 保証額 = 1,000,000 × 0.06552 = 65,520。7 年目は 262,144 × 0.2 = 52,428 で下回る → 262,144 × 0.25
    expect(amounts(asset({ method: "declining" }), 2025, 11)).toEqual([
      200_000, 160_000, 128_000, 102_400, 81_920, 65_536, 65_536, 65_536, 65_536, 65_535, 0,
    ]);
  });

  it("取得した年だけ月割りにする", () => {
    const a = asset({ method: "declining", acquiredOn: new Date("2025-10-05") });
    // 1,000,000 × 0.2 × 3/12 = 50,000。翌年は 950,000 × 0.2
    expect(amounts(a, 2025, 2)).toEqual([50_000, 190_000]);
  });

  it("耐用年数 2 年は、償却率 1.000 で 1 円まで償却する", () => {
    const a = asset({ method: "declining", usefulLife: 2, acquiredOn: new Date("2025-07-01") });
    expect(amounts(a, 2025, 3)).toEqual([500_000, 499_999, 0]);
  });
});

describe("計算しないもの", () => {
  it("取得より前の年は null", () => {
    expect(depreciationForYear(asset(), 2024)).toBeNull();
  });

  it("古い取得日・表に無い耐用年数・知らない償却方法は理由を返す", () => {
    const on = (date: string, method: string) =>
      depreciationUnsupportedReason(asset({ acquiredOn: new Date(date), method }));
    expect(on("2007-04-01", "straight")).toBeNull();
    expect(on("2007-03-31", "straight")).toContain("2007年4月1日");
    expect(on("2012-04-01", "declining")).toBeNull();
    expect(on("2012-03-31", "declining")).toContain("2012年4月1日");
    expect(on("2025-01-01", "sum-of-years")).toContain("償却方法");
    expect(depreciationUnsupportedReason(asset({ usefulLife: 1 }))).toContain("耐用年数");
    expect(() => depreciationForYear(asset({ usefulLife: 101 }), 2025)).toThrow("耐用年数");
  });
});
