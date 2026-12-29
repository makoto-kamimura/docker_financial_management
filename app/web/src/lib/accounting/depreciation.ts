// 固定資産の減価償却の計算（純関数）。
//
//   定額法: 取得価額 × 定額法の償却率
//   定率法: 期首の未償却残高 × 定率法の償却率。その額が償却保証額（取得価額 × 保証率）を下回った年からは、
//           その年の期首の残高（改定取得価額）× 改定償却率
//
// - 年の途中で取得した年は、その月から 12 月までの月数で月割りにする（1 か月未満は 1 か月）。
// - 残存価額は無く、帳簿価額が 1 円になるまで償却する。1 円未満の端数は切り捨てる。
// - 年度は暦年。償却額と年末の帳簿価額は取得した年から順に計算して決めるので、計上した順番や、
//   計上していない年があることには左右されない。
// - 償却率が今の表と違う古い資産（計算の形も違う旧定額法・旧定率法など）は計算しない。

import {
  depreciationRate,
  MAX_USEFUL_LIFE,
  MIN_USEFUL_LIFE,
} from "@/lib/accounting/depreciation-rates";

export const DEPRECIATION_METHODS = ["straight", "declining"] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];

export type DepreciableAsset = {
  /** 取得日（事業で使い始めた日）。日付だけを使う（UTC の 0 時で保存している） */
  acquiredOn: Date;
  acquisitionCost: number;
  usefulLife: number;
  method: string;
};

export type DepreciationResult = {
  /** その年の償却額 */
  amount: number;
  /** その年に使った月数 */
  months: number;
  /** その年の末の帳簿価額 */
  closing: number;
  // 決算書の「減価償却費の計算」に書く、計算の途中の値
  /** 償却の基礎になる金額（定額法は取得価額、定率法は期首の未償却残高か改定取得価額） */
  base: number;
  /** 償却率か改定償却率（× 1000） */
  rate: number;
  /** 償却保証額（定率法だけ） */
  guarantee: number | null;
};

/** 備忘価額。帳簿価額はこの額まで残す */
const MEMORANDUM_VALUE = 1;

/** 償却方法ごとの、今の償却率の表が使える最初の取得日 */
const SUPPORTED_FROM: Record<DepreciationMethod, { date: string; label: string }> = {
  straight: { date: "2007-04-01", label: "定額法は、2007年4月1日" },
  declining: { date: "2012-04-01", label: "定率法は、2012年4月1日" },
};

const isMethod = (method: string): method is DepreciationMethod =>
  (DEPRECIATION_METHODS as readonly string[]).includes(method);

/** 計算できない資産なら、その理由。計算できるなら null */
export function depreciationUnsupportedReason(
  asset: Pick<DepreciableAsset, "acquiredOn" | "usefulLife" | "method">,
): string | null {
  if (!isMethod(asset.method)) return "償却方法は定額法か定率法で指定してください";
  if (!depreciationRate(asset.usefulLife)) {
    return `耐用年数は ${MIN_USEFUL_LIFE}〜${MAX_USEFUL_LIFE} 年で指定してください`;
  }
  const from = SUPPORTED_FROM[asset.method];
  if (asset.acquiredOn.toISOString().slice(0, 10) < from.date) {
    return `${from.label}以後に取得した資産だけを計算できます`;
  }
  return null;
}

/** a × b ÷ c（円未満切り捨て）。大きい額でも誤差が出ないよう BigInt で計算する */
const mulDivFloor = (a: number, b: number, c: number) =>
  Number((BigInt(a) * BigInt(b)) / BigInt(c));

/**
 * 指定した年の償却額。取得より前の年は null。償却し終わった年の償却額は 0。
 * 計算できない資産（depreciationUnsupportedReason が理由を返すもの）は例外にする。
 */
export function depreciationForYear(
  asset: DepreciableAsset,
  year: number,
): DepreciationResult | null {
  const reason = depreciationUnsupportedReason(asset);
  if (reason) throw new Error(reason);
  const firstYear = asset.acquiredOn.getUTCFullYear();
  if (year < firstYear) return null;

  const rate = depreciationRate(asset.usefulLife)!;
  const cost = Math.floor(asset.acquisitionCost);
  let closing = cost;
  /** 定率法で償却保証額を下回った年の期首の残高 */
  let revisedBase: number | null = null;
  const guarantee =
    asset.method === "declining" && rate.guarantee !== null
      ? mulDivFloor(cost, rate.guarantee, 100_000)
      : null;
  let result: DepreciationResult = {
    amount: 0,
    months: 0,
    closing,
    base: cost,
    rate: 0,
    guarantee,
  };

  for (let y = firstYear; y <= year; y++) {
    const opening = closing;
    const months = y === firstYear ? 12 - asset.acquiredOn.getUTCMonth() : 12;
    // 償却の基礎になる金額と、償却率（改定償却率）
    let base = cost;
    let applied = rate.straight;
    if (asset.method === "declining") {
      const { revised, guarantee } = rate;
      // 保証額との比較は、月割りにする前の 1 年分の額で行う
      if (
        revisedBase === null &&
        revised !== null &&
        guarantee !== null &&
        BigInt(opening) * BigInt(rate.declining) * 100n < BigInt(cost) * BigInt(guarantee)
      ) {
        revisedBase = opening;
      }
      base = revisedBase ?? opening;
      applied = revisedBase !== null ? revised! : rate.declining;
    }
    const amount = Math.min(
      mulDivFloor(base, applied * months, 1000 * 12),
      Math.max(opening - MEMORANDUM_VALUE, 0),
    );
    closing = opening - amount;
    result = { amount, months, closing, base, rate: applied, guarantee };
    if (closing <= MEMORANDUM_VALUE && y < year) {
      return { ...result, amount: 0, months: 12, base: revisedBase ?? cost };
    }
  }
  return result;
}
