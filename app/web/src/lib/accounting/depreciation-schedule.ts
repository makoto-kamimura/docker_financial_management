// 青色申告決算書の「減価償却費の計算」の行（純関数）。
//
// 本年分の償却費は、計上した額を書く（損益計算書の減価償却費と合わせるため）。計算の途中の値（基礎になる金額・
// 償却率・月数）は depreciation.ts の計算から取る。
import { depreciatedBefore, type BookFixedAsset } from "@/lib/accounting/book-postings";
import { depreciationForYear, depreciationUnsupportedReason } from "@/lib/accounting/depreciation";

export type DepreciationRow = {
  id: number;
  name: string;
  /** 取得日（YYYY-MM-DD） */
  acquiredOn: string;
  acquisitionCost: number;
  /** 償却保証額（定率法だけ） */
  guarantee: number | null;
  /** 償却の基礎になる金額 */
  base: number | null;
  method: string;
  usefulLife: number;
  /** 償却率か改定償却率（例: 0.25） */
  rate: number | null;
  /** 本年中の償却期間（月） */
  months: number | null;
  /** 計上した本年分の償却費。計上していなければ null */
  amount: number | null;
  /** 未償却残高（期末残高）。本年中に除却・売却した資産は null */
  closing: number | null;
  /** 除却・売却した日（本年中だけ） */
  disposedOn: string | null;
};

/** その年に持っていた固定資産（取得の古い順） */
export function depreciationSchedule(assets: BookFixedAsset[], year: number): DepreciationRow[] {
  return assets
    .filter(
      (a) =>
        a.acquiredYmd <= `${year}-12-31` && !(a.disposedYmd && a.disposedYmd < `${year}-01-01`),
    )
    .sort((a, b) => a.acquiredYmd.localeCompare(b.acquiredYmd) || a.id - b.id)
    .map((a) => {
      const calc = depreciationUnsupportedReason(a) === null ? depreciationForYear(a, year) : null;
      const amount = a.recorded.get(year) ?? null;
      const disposedOn = a.disposedYmd && a.disposedYmd <= `${year}-12-31` ? a.disposedYmd : null;
      return {
        id: a.id,
        name: a.name,
        acquiredOn: a.acquiredYmd,
        acquisitionCost: a.acquisitionCost,
        guarantee: calc?.guarantee ?? null,
        base: calc?.base ?? null,
        method: a.method,
        usefulLife: a.usefulLife,
        rate: calc ? calc.rate / 1000 : null,
        months: calc?.months ?? null,
        amount,
        closing: disposedOn ? null : a.acquisitionCost - depreciatedBefore(a, year) - (amount ?? 0),
        disposedOn,
      };
    });
}
