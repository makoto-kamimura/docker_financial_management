// 実績から作る仕訳（auto-journal.ts）の材料を DB から読む。
//
// 年度は暦年（個人事業主の会計期間。実績の行の期間 fiscalYear と同じ）。決算書（scope=business）と同じ行を読むため、
// 実績の行は期間の年で選ぶ。事業用の口座・電子マネー等は、事業利用でない明細と振替・チャージの組も読む。
// 明細分け（通販の注文）に紐付いた明細は、商品ごとの行（内訳）に分けて読む（科目・金額・事業利用は内訳のもの、
// お金の出どころは明細の口座・カード）。
// 売掛金・買掛金・棚卸・固定資産・借入金は台帳から（book-postings-data.ts）、資産・負債の科目の前年までの残高は
// 前年までの仕訳と明細から繰り越す。
import type { TenantDbClient } from "@/lib/server/tenant-db";
import { toYmd, monthEndYmd } from "@/lib/ledger/actuals-coverage";
import {
  bookAccountOf,
  buildAutoBook,
  carryJournals,
  type AccountRef,
  type AutoBook,
  type AutoEntryInput,
  type AutoJournalInput,
  type AutoRecordInput,
  type MoneySource,
  type OwnAccounts,
} from "@/lib/accounting/auto-journal";
import { ACCUMULATED_DEPRECIATION_ACCOUNT_CODE } from "@/lib/accounting/business-accounts";
import { bookNotices, type SettledBill } from "@/lib/accounting/book-notices";
import type {
  BillDirection,
  BookFixedAsset,
  CarriedBalance,
  PlAdjustment,
} from "@/lib/accounting/book-postings";
import { loadBookPostings } from "@/lib/accounting/book-postings-data";
import { isIssueOrStockJournal, SYSTEM_JOURNAL } from "@/lib/accounting/system-journals";
import { businessPortion } from "@/lib/shared/business-use";

const ACCOUNT_SELECT = { id: true, code: true, name: true, category: true } as const;

const RECORD_SELECT = {
  id: true,
  amount: true,
  journalEntryId: true,
  period: { select: { fiscalYear: true, month: true } },
  account: { select: ACCOUNT_SELECT },
} as const;

const toRecord = (r: {
  id: number;
  amount: unknown;
  journalEntryId: number | null;
  period: { fiscalYear: number; month: number };
  account: AccountRef | null;
}): AutoRecordInput => ({
  id: r.id,
  date: monthEndYmd(r.period.fiscalYear, r.period.month),
  account: r.account!,
  amount: Number(r.amount),
  journalEntryId: r.journalEntryId,
});

const JOURNAL_SELECT = {
  id: true,
  transactionDate: true,
  description: true,
  _count: { select: { financialRecords: true } },
  details: {
    select: { side: true, amount: true, account: { select: ACCOUNT_SELECT } },
    orderBy: [{ side: "asc" as const }, { id: "asc" as const }],
  },
};

type JournalRow = {
  id: number;
  transactionDate: Date;
  description: string;
  _count: { financialRecords: number };
  details: { side: string; amount: unknown; account: AccountRef }[];
};

const toJournal = (j: JournalRow): AutoJournalInput => ({
  id: j.id,
  date: toYmd(j.transactionDate),
  description: j.description,
  linked: j._count.financialRecords > 0,
  lines: j.details.map((d) => ({
    account: d.account,
    side: d.side === "credit" ? "credit" : "debit",
    amount: Number(d.amount),
  })),
});

/** 台帳から作る仕訳と同じ内容の、登録のときに記録した仕訳か */
function isReplaced(j: AutoJournalInput, bills: Record<BillDirection, SettledBill[]>): boolean {
  if (j.linked) return false;
  if (isIssueOrStockJournal(j.description)) return true;
  return (["receivable", "payable"] as const).some((direction) =>
    bills[direction].some(
      (b) =>
        b.settledOn === j.date &&
        j.description === SYSTEM_JOURNAL.settlement[direction](b.name) &&
        j.lines.some((l) => l.amount === b.settledAmount),
    ),
  );
}

/** 償却の仕訳で、減価償却累計額が増えた額 */
const depreciationIn = (book: AutoBook) =>
  book.journals
    .filter((j) => j.source === "journal")
    .flatMap((j) => j.lines)
    .filter((l) => book.accounts.get(l.key)?.code === ACCUMULATED_DEPRECIATION_ACCOUNT_CODE)
    .reduce((s, l) => s + (l.side === "credit" ? l.amount : -l.amount), 0);

export type BusinessBooks = {
  book: AutoBook;
  /** 決算書の損益に、実績とは別に足す額 */
  adjustments: PlAdjustment[];
  /** 決算の前に確かめてほしいこと */
  notices: string[];
  /** 固定資産の台帳（決算書の「減価償却費の計算」） */
  assets: BookFixedAsset[];
};

export async function loadAutoBook(
  db: TenantDbClient,
  tenantId: number,
  year: number,
): Promise<AutoBook> {
  return (await loadBusinessBooks(db, tenantId, year)).book;
}

export async function loadBusinessBooks(
  db: TenantDbClient,
  tenantId: number,
  year: number,
): Promise<BusinessBooks> {
  const [banks, cards] = await Promise.all([
    db.bankAccount.findMany({
      where: { tenantId },
      select: { id: true, name: true, businessUse: true, balanceAdjustment: true },
    }),
    db.linkedAccount.findMany({
      where: { tenantId },
      select: { id: true, name: true, type: true, businessUse: true },
    }),
  ]);
  const bankById = new Map(banks.map((b) => [b.id, b]));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const sourceOf = (r: {
    kind: string | null;
    bankAccountId: number | null;
    cardAccountId: number | null;
  }): MoneySource => {
    const bank =
      r.kind === "BANK" && r.bankAccountId !== null ? bankById.get(r.bankAccountId) : null;
    if (bank) return { type: "bank", id: bank.id, name: bank.name, businessUse: bank.businessUse };
    const card =
      r.kind === "CARD" && r.cardAccountId !== null ? cardById.get(r.cardAccountId) : null;
    if (card) {
      return {
        type: "card",
        id: card.id,
        name: card.name,
        cardType: card.type,
        businessUse: card.businessUse,
      };
    }
    return { type: "cash" };
  };
  const businessBankIds = banks.filter((b) => b.businessUse).map((b) => b.id);
  const businessCardIds = cards
    .filter((c) => c.businessUse && c.type !== "CREDIT_CARD")
    .map((c) => c.id);
  const onBookSource = [
    ...(businessBankIds.length
      ? [{ kind: "BANK" as const, bankAccountId: { in: businessBankIds } }]
      : []),
    ...(businessCardIds.length
      ? [{ kind: "CARD" as const, cardAccountId: { in: businessCardIds } }]
      : []),
  ];

  const inYear = { period: { fiscalYear: year } };
  const beforeYear = { period: { fiscalYear: { lt: year } } };
  const balanceSheetAccount = { category: { in: ["ASSET" as const, "LIABILITY" as const] } };
  const [
    ledgers,
    entryRows,
    recordRows,
    journalRows,
    priorJournalRows,
    priorEntryRows,
    priorRecordRows,
    openingBank,
    openingCard,
    ownCandidates,
  ] = await Promise.all([
    loadBookPostings(db, tenantId, year),
    // 明細: 事業利用のもの（内訳に事業利用があるものを含む）、または事業用の口座・電子マネー等のもの
    db.financialRecord.findMany({
      where: {
        tenantId,
        ...inYear,
        kind: { not: null },
        OR: [{ businessUse: true }, { splits: { some: { businessUse: true } } }, ...onBookSource],
      },
      select: {
        id: true,
        date: true,
        description: true,
        amount: true,
        flow: true,
        kind: true,
        bankAccountId: true,
        cardAccountId: true,
        businessUse: true,
        businessRatio: true,
        transferGroupId: true,
        chargeGroupId: true,
        account: { select: ACCOUNT_SELECT },
        splits: {
          select: {
            id: true,
            description: true,
            amount: true,
            flow: true,
            businessUse: true,
            businessRatio: true,
            account: { select: ACCOUNT_SELECT },
          },
          orderBy: { id: "asc" },
        },
      },
      orderBy: { id: "asc" },
    }),
    // 明細でない実績の行（明細分けの内訳の行は、明細と一緒に読む）
    db.financialRecord.findMany({
      where: { tenantId, ...inYear, kind: null, splitOfId: null, accountId: { not: null } },
      select: RECORD_SELECT,
      orderBy: { id: "asc" },
    }),
    // 仕訳: その年の実績の行が結び付いているもの、または実績の行を持たずその年の日付のもの
    db.journalEntry.findMany({
      where: {
        tenantId,
        OR: [
          { financialRecords: { some: { ...inYear } } },
          {
            financialRecords: { none: {} },
            transactionDate: { gte: new Date(year, 0, 1), lt: new Date(year + 1, 0, 1) },
          },
        ],
      },
      select: JOURNAL_SELECT,
    }),
    // 前年までの仕訳と、資産・負債の科目を付けた事業利用の明細（残高を繰り越す）
    db.journalEntry.findMany({
      where: {
        tenantId,
        transactionDate: { lt: new Date(year, 0, 1) },
        details: { some: { account: balanceSheetAccount } },
      },
      select: JOURNAL_SELECT,
    }),
    db.financialRecord.findMany({
      where: {
        tenantId,
        ...beforeYear,
        businessUse: true,
        account: balanceSheetAccount,
      },
      select: { amount: true, businessRatio: true, account: { select: ACCOUNT_SELECT } },
    }),
    // 前年までの、仕訳の無い損益の実績の行（同じ額の仕訳を当てて、その資産・負債の行を繰り越す）
    db.financialRecord.findMany({
      where: {
        tenantId,
        ...beforeYear,
        kind: null,
        splitOfId: null,
        journalEntryId: null,
        account: { category: { notIn: ["ASSET", "LIABILITY"] } },
      },
      select: RECORD_SELECT,
      orderBy: { id: "asc" },
    }),
    businessBankIds.length
      ? db.financialRecord.groupBy({
          by: ["bankAccountId"],
          where: {
            tenantId,
            kind: "BANK",
            bankAccountId: { in: businessBankIds },
            period: { fiscalYear: { lt: year } },
          },
          _sum: { flow: true },
        })
      : [],
    businessCardIds.length
      ? db.financialRecord.groupBy({
          by: ["cardAccountId"],
          where: {
            tenantId,
            kind: "CARD",
            cardAccountId: { in: businessCardIds },
            period: { fiscalYear: { lt: year } },
          },
          _sum: { flow: true },
        })
      : [],
    db.account.findMany({
      where: {
        tenantId,
        name: { in: ["事業主貸", "事業主借", "元入金", "普通預金", "預け金"] },
      },
      select: ACCOUNT_SELECT,
    }),
  ]);

  const entries: AutoEntryInput[] = entryRows.flatMap((r) => {
    const base = {
      date: r.date ? toYmd(r.date) : `${year}-01-01`,
      source: sourceOf(r),
      pairId: r.transferGroupId ?? r.chargeGroupId,
    };
    const rows = r.splits.length > 0 ? r.splits : [r];
    return rows.map((x) => ({
      ...base,
      id: x.id,
      description:
        x === r ? (r.description ?? "") : `${r.description ?? ""}（${x.description ?? ""}）`,
      account: x.account,
      amount: Number(x.amount),
      flow: Number(x.flow ?? 0),
      businessUse: x.businessUse,
      businessRatio: x.businessRatio === null ? null : Number(x.businessRatio),
    }));
  });

  const openingByBank = new Map(
    openingBank.map((g) => [g.bankAccountId, Number(g._sum.flow ?? 0)]),
  );
  const openingByCard = new Map(
    openingCard.map((g) => [g.cardAccountId, Number(g._sum.flow ?? 0)]),
  );
  const openings = [
    ...businessBankIds.map((id) => {
      const b = bankById.get(id)!;
      return {
        source: { type: "bank", id, name: b.name, businessUse: true } as MoneySource,
        balance: (openingByBank.get(id) ?? 0) + Number(b.balanceAdjustment ?? 0),
      };
    }),
    ...businessCardIds.map((id) => {
      const c = cardById.get(id)!;
      return {
        source: {
          type: "card",
          id,
          name: c.name,
          cardType: c.type,
          businessUse: true,
        } as MoneySource,
        balance: openingByCard.get(id) ?? 0,
      };
    }),
  ];

  // 同じ名前の科目が 1 つだけなら、その科目を使う（区分も合うときだけ）
  const own: OwnAccounts = {};
  const pick = (name: string, categories: string[]) => {
    const hits = ownCandidates.filter((a) => a.name === name && categories.includes(a.category));
    return hits.length === 1 ? hits[0] : undefined;
  };
  own.draw = pick("事業主貸", ["ASSET"]);
  own.contribution = pick("事業主借", ["LIABILITY", "OTHER"]);
  own.capital = pick("元入金", ["LIABILITY", "OTHER"]);
  own.deposit = pick("普通預金", ["ASSET"]);
  own.prepaid = pick("預け金", ["ASSET"]);

  const isOwn = (j: AutoJournalInput) => !isReplaced(j, ledgers.bills);
  const carriedAccounts: CarriedBalance[] = [
    ...carryJournals(priorJournalRows.map(toJournal).filter(isOwn), priorRecordRows.map(toRecord)),
    ...priorEntryRows.map((r) => ({
      account: bookAccountOf(r.account!),
      balance: businessPortion(Number(r.amount), Number(r.businessRatio ?? 0)),
    })),
  ];

  const book = buildAutoBook({
    startDate: `${year}-01-01`,
    entries,
    records: recordRows.map(toRecord),
    journals: journalRows.map(toJournal).filter(isOwn),
    openings,
    postings: ledgers.postings,
    carried: ledgers.carried,
    carriedAccounts,
    own,
  });
  return {
    book,
    adjustments: ledgers.adjustments,
    notices: bookNotices({ ...ledgers, year, entries, bookedDepreciation: depreciationIn(book) }),
    assets: ledgers.assets,
  };
}
