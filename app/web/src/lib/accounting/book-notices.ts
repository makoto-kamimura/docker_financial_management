// 決算書を確定する前に確かめてほしいこと（純関数）。貸借対照表の上に出す。
// 帳簿は台帳と明細から自動で作るので、登録漏れがあっても貸借は合ってしまう。漏れに気づけるようにする。

import type { AutoEntryInput } from "@/lib/accounting/auto-journal";
import {
  stockTakingDate,
  type BillDirection,
  type BillInput,
  type BookFixedAsset,
} from "@/lib/accounting/book-postings";
import { depreciationForYear, depreciationUnsupportedReason } from "@/lib/accounting/depreciation";

/** 入金・支払の登録と口座の明細を、同じものとみなす日数の差 */
const SETTLEMENT_DAYS = 10;

const yen = (v: number) => `${v.toLocaleString("ja-JP")} 円`;
const dayOf = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / 86_400_000;

const WORDS = {
  receivable: {
    bill: "売掛金",
    open: "未入金",
    settle: "入金",
    page: "売掛金管理",
    entry: "売上",
    missing: "その分の売上が決算書に入りません",
  },
  payable: {
    bill: "買掛金",
    open: "未払い",
    settle: "支払",
    page: "買掛金管理",
    entry: "仕入・経費",
    missing: "その分の費用が決算書に入りません",
  },
} as const;

export type SettledBill = BillInput & { settledAmount: number };

export type NoticeInput = {
  year: number;
  bills: Record<BillDirection, SettledBill[]>;
  /** 年度の明細（帳簿の材料） */
  entries: AutoEntryInput[];
  inventories: { name: string; date: string; closed: boolean }[];
  assets: BookFixedAsset[];
  /** 年度の帳簿に入っている償却の額（減価償却累計額の増えた分） */
  bookedDepreciation: number;
};

export function bookNotices(input: NoticeInput): string[] {
  const { year, entries, inventories, assets } = input;
  const notices: string[] = [];
  const yearEnd = `${year}-12-31`;
  const inYear = (d: string) => d.startsWith(`${year}-`);

  for (const direction of ["receivable", "payable"] as const) {
    const w = WORDS[direction];
    const bills = input.bills[direction];

    const open = bills.filter(
      (b) => b.issuedOn <= yearEnd && (b.settledOn === null || b.settledOn > yearEnd),
    );
    if (open.length > 0) {
      const total = open.reduce((s, b) => s + b.amount, 0);
      notices.push(
        `${year}年末に${w.open}の${w.bill}が ${open.length} 件（${yen(total)}）あります。もう${w.settle}が済んでいるものは、${w.page}で${w.settle}を登録してください（登録しないと${w.entry}が二重になります）。`,
      );
    }

    // 入金・支払の登録ごとに、日付と額の合う事業利用の明細を 1 つ探す
    const used = new Set<number>();
    const wanted = direction === "receivable" ? ["REVENUE"] : ["COGS", "EXPENSE"];
    const orphans = bills.filter((b) => {
      if (!b.settledOn || !inYear(b.settledOn)) return false;
      const hit = entries.find(
        (e) =>
          !used.has(e.id) &&
          e.businessUse &&
          e.account !== null &&
          wanted.includes(e.account.category) &&
          e.flow === (direction === "receivable" ? b.settledAmount : -b.settledAmount) &&
          Math.abs(dayOf(e.date) - dayOf(b.settledOn!)) <= SETTLEMENT_DAYS,
      );
      if (hit) used.add(hit.id);
      return !hit;
    });
    if (orphans.length > 0) {
      notices.push(
        `${w.settle}を登録した${w.bill}のうち ${orphans.length} 件は、同じ額の${w.entry}の明細が見つかりません（${orphans
          .map((b) => `${b.name} ${b.settledOn}`)
          .join("、")}）。${w.settle}の明細を事業利用の${w.entry}にしないと、${w.missing}。`,
      );
    }
  }

  const undepreciated = assets.filter(
    (a) =>
      a.disposedYmd === null &&
      a.acquiredYmd <= yearEnd &&
      !a.recorded.has(year) &&
      depreciationUnsupportedReason(a) === null &&
      (depreciationForYear(a, year)?.amount ?? 0) > 0,
  );
  if (undepreciated.length > 0) {
    notices.push(
      `${year}年の償却を計上していない固定資産があります（${undepreciated.map((a) => a.name).join("、")}）。固定資産で償却を計上すると、経費と帳簿価額に入ります。`,
    );
  }

  const recorded = assets.reduce((s, a) => s + (a.recorded.get(year) ?? 0), 0);
  if (recorded !== input.bookedDepreciation) {
    notices.push(
      `固定資産に記録した${year}年の償却（${yen(recorded)}）と、帳簿に入っている償却（${yen(input.bookedDepreciation)}）が合いません。このままだと、期末の帳簿価額が翌年の期首とずれます。固定資産の償却履歴と、決算書の減価償却費を確かめてください。`,
    );
  }

  const disposed = assets.filter((a) => a.disposedYmd !== null && inYear(a.disposedYmd));
  if (disposed.length > 0) {
    notices.push(
      `除却・売却した固定資産の帳簿価額は、事業主貸に移しています（${disposed.map((a) => a.name).join("、")}）。捨てたときの損失（除却損）を経費にする場合は、別に計上してください。`,
    );
  }

  const target = stockTakingDate(year);
  const unused = inventories.filter((i) => inYear(i.date) && !(i.closed && i.date === target));
  if (unused.length > 0) {
    notices.push(
      `決算書に入れていない棚卸があります（${unused.map((i) => i.name).join("、")}）。期末の棚卸に使うのは、${year}年12月31日の日付で確定したものだけです。`,
    );
  }
  return notices;
}
