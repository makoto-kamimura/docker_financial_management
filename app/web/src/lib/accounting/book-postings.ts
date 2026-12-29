// 個人事業主モードの帳簿（auto-journal.ts）に、台帳から入れる仕訳と、前年から繰り越す残高（純関数）。
//
// 売掛金・買掛金・棚卸・固定資産・事業用の借入金は、実績の明細だけでは分からないので、それぞれの台帳から作る。
// 登録のときに記録した自動の仕訳は使わない（あとで台帳の金額を直したり消したりしても、仕訳は変わらないため）。
//
//   - 売掛金: 請求した日に 売掛金／売上高。入金した日に 売上高／売掛金 で戻す。
//     入金は口座の明細から売上に入る（普通預金／売上）ので、合わせると 普通預金／売掛金 と同じになる。買掛金も同じ。
//   - 棚卸: 12 月 31 日付けで確定した棚卸だけを使う。期末に 棚卸資産／期末商品棚卸高、翌年の期首に
//     期首商品棚卸高／棚卸資産。
//   - 固定資産: 取得した日に取得価額を資産に立てる。お金の出どころは分からないので、相手は事業主借
//     （購入の明細は事業利用にしない約束なので、事業用の口座から払ったときは明細の側が事業主貸になる）。
//     償却の仕訳は、計上したときの記録（減価償却費／減価償却累計額）を使う。除却・売却した日に帳簿価額を事業主貸へ移す。
//   - 借入金: 借りた日に負債に立て、返した元金を減らす。相手は固定資産と同じく事業主貸・事業主借。
//
// 前年から繰り越す残高は、前の年の帳簿の期末の残高と一致する（どちらも同じ台帳から同じ決まりで作る）。

import type { BookAccount, BookLine } from "@/lib/accounting/auto-journal";
import {
  depreciationForYear,
  depreciationUnsupportedReason,
  type DepreciableAsset,
} from "@/lib/accounting/depreciation";

export type Posting = {
  /** YYYY-MM-DD */
  date: string;
  description: string;
  source: "bill" | "inventory" | "asset" | "loan";
  refId: number;
  /** 借方と貸方がそろわない分は、帳簿に入れるときに事業主貸・事業主借で埋める */
  lines: { account: BookAccount; side: BookLine["side"]; amount: number }[];
};

/** 前年の期末の残高。資産は借方、負債は貸方の残高を正とする */
export type CarriedBalance = { account: BookAccount; balance: number };

export type YearPostings = { postings: Posting[]; carried: CarriedBalance[] };

const inYear = (date: string, year: number) => date.slice(0, 4) === String(year);
const before = (date: string, year: number) => date < `${year}-01-01`;

// ── 売掛金・買掛金 ───────────────────────────────────────────────

export type BillInput = {
  id: number;
  /** 取引先 */
  name: string;
  amount: number;
  issuedOn: string;
  /** 入金・支払をした日（未入金・未払なら null） */
  settledOn: string | null;
};

export type BillDirection = "receivable" | "payable";

const BILL_WORDS = {
  receivable: { issue: "売掛金の発生", settle: "売掛金の入金" },
  payable: { issue: "買掛金の発生", settle: "買掛金の支払" },
} as const;

export function billPostings(
  bills: BillInput[],
  direction: BillDirection,
  accounts: { bill: BookAccount; counter: BookAccount },
  year: number,
): YearPostings {
  // 売掛金は借方、買掛金は貸方で増える
  const [up, down] =
    direction === "receivable" ? (["debit", "credit"] as const) : (["credit", "debit"] as const);
  const words = BILL_WORDS[direction];
  const postings: Posting[] = [];
  let balance = 0;
  for (const b of bills) {
    if (before(b.issuedOn, year)) balance += b.amount;
    if (b.settledOn && before(b.settledOn, year)) balance -= b.amount;
    if (inYear(b.issuedOn, year)) {
      postings.push({
        date: b.issuedOn,
        description: `${b.name} ${words.issue}`,
        source: "bill",
        refId: b.id,
        lines: [
          { account: accounts.bill, side: up, amount: b.amount },
          { account: accounts.counter, side: down, amount: b.amount },
        ],
      });
    }
    if (b.settledOn && inYear(b.settledOn, year)) {
      postings.push({
        date: b.settledOn,
        description: `${b.name} ${words.settle}（口座の明細と二重にならないよう戻す）`,
        source: "bill",
        refId: b.id,
        lines: [
          { account: accounts.counter, side: up, amount: b.amount },
          { account: accounts.bill, side: down, amount: b.amount },
        ],
      });
    }
  }
  return { postings, carried: [{ account: accounts.bill, balance }] };
}

// ── 棚卸 ────────────────────────────────────────────────────────

/** 確定した棚卸 */
export type InventoryInput = { id: number; name: string; date: string; amount: number };

export const OPENING_STOCK: BookAccount = {
  key: "stock:opening",
  code: "4990",
  name: "期首商品棚卸高",
  category: "COGS",
  sub: null,
};
export const CLOSING_STOCK: BookAccount = {
  key: "stock:closing",
  code: "5990",
  name: "期末商品棚卸高",
  category: "COGS",
  sub: null,
};

/** 決算に使う棚卸の日付（その年の 12 月 31 日） */
export const stockTakingDate = (year: number) => `${year}-12-31`;

export function inventoryPostings(
  inventories: InventoryInput[],
  stock: BookAccount,
  year: number,
): YearPostings {
  const at = (y: number) => inventories.filter((i) => i.date === stockTakingDate(y));
  const opening = at(year - 1);
  return {
    carried: [{ account: stock, balance: opening.reduce((s, i) => s + i.amount, 0) }],
    postings: [
      ...opening.map((i) => ({
        date: `${year}-01-01`,
        description: `期首の棚卸（${i.name}）`,
        source: "inventory" as const,
        refId: i.id,
        lines: [
          { account: OPENING_STOCK, side: "debit" as const, amount: i.amount },
          { account: stock, side: "credit" as const, amount: i.amount },
        ],
      })),
      ...at(year).map((i) => ({
        date: i.date,
        description: `期末の棚卸（${i.name}）`,
        source: "inventory" as const,
        refId: i.id,
        lines: [
          { account: stock, side: "debit" as const, amount: i.amount },
          { account: CLOSING_STOCK, side: "credit" as const, amount: i.amount },
        ],
      })),
    ],
  };
}

// ── 固定資産 ─────────────────────────────────────────────────────

export type BookFixedAsset = DepreciableAsset & {
  id: number;
  name: string;
  /** tangible / intangible */
  category: string;
  /** 取得日・除却や売却の日（YYYY-MM-DD） */
  acquiredYmd: string;
  disposedYmd: string | null;
  /** 計上した償却（年度 → 額） */
  recorded: Map<number, number>;
};

/**
 * その年に入る前までの償却の合計。計上した年はその額、計上していない年は計算した額で数える
 * （アプリを使い始める前に取得した資産は、それまでの年の償却を計上していないため）。
 */
export function depreciatedBefore(asset: BookFixedAsset, year: number): number {
  const computable = depreciationUnsupportedReason(asset) === null;
  let total = 0;
  for (let y = Number(asset.acquiredYmd.slice(0, 4)); y < year; y++) {
    total +=
      asset.recorded.get(y) ?? (computable ? (depreciationForYear(asset, y)?.amount ?? 0) : 0);
  }
  return Math.min(total, asset.acquisitionCost);
}

const assetAccount = (a: BookFixedAsset): BookAccount => ({
  key: `asset:${a.id}`,
  ...(a.category === "intangible"
    ? { code: "2200", name: "無形固定資産" }
    : { code: "2000", name: "有形固定資産" }),
  category: "ASSET",
  sub: a.name,
});

export function fixedAssetPostings(
  assets: BookFixedAsset[],
  accumulated: BookAccount,
  year: number,
): YearPostings {
  const postings: Posting[] = [];
  const carried: CarriedBalance[] = [];
  for (const a of assets) {
    if (a.acquiredYmd > `${year}-12-31`) continue;
    if (a.disposedYmd && before(a.disposedYmd, year)) continue;
    const account = assetAccount(a);
    const opening = before(a.acquiredYmd, year) ? depreciatedBefore(a, year) : 0;
    if (before(a.acquiredYmd, year)) {
      carried.push({ account, balance: a.acquisitionCost });
      // 減価償却累計額は資産のマイナスとして持つ
      carried.push({ account: accumulated, balance: -opening });
    } else {
      postings.push({
        date: a.acquiredYmd,
        description: `${a.name} 固定資産の取得`,
        source: "asset",
        refId: a.id,
        lines: [{ account, side: "debit", amount: a.acquisitionCost }],
      });
    }
    if (a.disposedYmd && inYear(a.disposedYmd, year)) {
      const total = opening + (a.recorded.get(year) ?? 0);
      postings.push({
        // 償却の仕訳（12 月 31 日）より前の日付でも、年の末には累計額と打ち消し合う
        date: a.disposedYmd,
        description: `${a.name} 固定資産の除却・売却`,
        source: "asset",
        refId: a.id,
        lines: [
          { account: accumulated, side: "debit", amount: total },
          { account, side: "credit", amount: a.acquisitionCost },
        ],
      });
    }
  }
  return { postings, carried };
}

// ── 借入金 ───────────────────────────────────────────────────────

export type BookLoan = {
  id: number;
  lender: string;
  amount: number;
  borrowedOn: string;
  /** 前年の末の残高 */
  opening: number;
  /** その年の末（まだ来ていなければ今日）の残高とその日付 */
  closing: number;
  closingOn: string;
  /** 返済の記録。無ければ、残高の差（返済予定から計算した元金）を 1 本にまとめる */
  repayments: { date: string; principal: number }[];
};

export function loanPostings(loans: BookLoan[], year: number): YearPostings {
  const postings: Posting[] = [];
  const carried: CarriedBalance[] = [];
  for (const l of loans) {
    const account: BookAccount = {
      key: `loan:${l.id}`,
      code: "3500",
      name: "借入金",
      category: "LIABILITY",
      sub: l.lender,
    };
    const push = (date: string, description: string, side: "debit" | "credit", amount: number) => {
      if (amount <= 0) return;
      postings.push({
        date,
        description,
        source: "loan",
        refId: l.id,
        lines: [{ account, side, amount }],
      });
    };
    let balance = l.opening;
    carried.push({ account, balance });
    if (inYear(l.borrowedOn, year)) {
      balance += l.amount;
      push(l.borrowedOn, `${l.lender} 借入`, "credit", l.amount);
    }
    const repaid = l.repayments.filter((r) => inYear(r.date, year) && r.date <= l.closingOn);
    if (l.repayments.length > 0) {
      for (const r of repaid.sort((a, b) => a.date.localeCompare(b.date))) {
        const principal = Math.min(r.principal, balance);
        balance -= principal;
        push(r.date, `${l.lender} 元金の返済`, "debit", principal);
      }
    } else {
      push(l.closingOn, `${l.lender} 元金の返済（返済予定から計算）`, "debit", balance - l.closing);
    }
  }
  return { postings, carried };
}

// ── まとめ ───────────────────────────────────────────────────────

export const mergePostings = (parts: YearPostings[]): YearPostings => ({
  postings: parts.flatMap((p) => p.postings),
  carried: parts.flatMap((p) => p.carried),
});

/** 決算書の損益に足す額（科目の自然な増加側が正） */
export type PlAdjustment = { account: BookAccount; month: number; amount: number };

/** 台帳から入れる仕訳のうち、損益の科目の分（売上高・仕入高・期首と期末の棚卸高） */
export function plAdjustments(postings: Posting[]): PlAdjustment[] {
  return postings.flatMap((p) =>
    p.lines
      .filter((l) => ["REVENUE", "COGS", "EXPENSE"].includes(l.account.category))
      .map((l) => ({
        account: l.account,
        month: Number(p.date.slice(5, 7)),
        amount:
          l.side === (l.account.category === "REVENUE" ? "credit" : "debit") ? l.amount : -l.amount,
      })),
  );
}
