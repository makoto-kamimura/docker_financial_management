// 実績から作る仕訳（個人事業主モードの仕訳帳・総勘定元帳・試算表）。
//
// 個人事業主モードでは仕訳を手で入れず、実績（明細と、明細でない実績の行）から複式の仕訳を作って見せる。
// 保存はせず、表示のたびに作る（実績を直せば帳簿もそのまま変わる）。データの読み込みは auto-journal-data.ts。
//
// 仕訳の作り方（借方と貸方の差は、事業主貸・事業主借で埋める）:
//   - 事業利用の明細: 科目に事業の分（按分した額）を立てる。出どころが事業用の口座・電子マネー等なら、
//     明細の全額をその口座に立て、家計の分は事業主貸（出金）・事業主借（入金）になる。
//     出どころが現金・クレジットカード・事業用でない口座なら、事業主が立て替えた（受け取った）ものとして
//     相手は事業主借（事業主貸）。
//     例: 事業用の口座から通信費 3,000 円を 50% で払った → 借方 通信費 1,500・事業主貸 1,500／貸方 普通預金 3,000
//   - 事業用の口座・電子マネー等の、事業利用でない明細: 口座と事業主貸（出金）・事業主借（入金）。
//   - 振替・チャージの組: 両方が事業用なら口座どうしの振替。片方だけなら事業主貸・事業主借。
//   - 明細でない実績の行: 仕訳から入った行はその仕訳をそのまま使う。仕訳の無い行（直接入力）は、
//     相手を事業主借・事業主貸にする。減価償却のように、同じ科目・同じ額の仕訳が別にあるときはその仕訳を使う。
//   - 実績に入らない仕訳のうち、損益の科目を含まないものはそのまま含める。
//     損益の科目を含むものは決算書と合わなくなるので含めず、件数を返す。
//     売掛金・買掛金の消込も、発生が帳簿に無ければ含めない（入金・支払は口座の明細から入るので、
//     含めると預金が二重になり、売掛金・買掛金がマイナスになる）。
//   - 台帳から入れる仕訳（postings）: 売掛金・買掛金・棚卸・固定資産・借入金（book-postings.ts）。
//   - 期首: 事業用の口座・電子マネー等の残高と、前年から繰り越す資産・負債の残高を立て、差を元入金にする。
//
// 損益の科目は、決算書（/api/closing/statements の scope=business）と同じ実績の行・同じ事業の分の額・同じ台帳から
// 作るので、試算表の損益は決算書の所得と一致する。

import { businessPortion } from "@/lib/shared/business-use";
import {
  ACCUMULATED_DEPRECIATION_ACCOUNT_CODE,
  AP_ACCOUNT_CODE,
  AR_ACCOUNT_CODE,
} from "@/lib/accounting/business-accounts";
import type { CarriedBalance, Posting } from "@/lib/accounting/book-postings";

/** 帳簿の科目の区分。CAPITAL は事業主借・元入金（資本の側） */
export type BookCategory =
  | "ASSET"
  | "LIABILITY"
  | "CAPITAL"
  | "REVENUE"
  | "COGS"
  | "EXPENSE"
  | "PROFIT"
  | "OTHER";

export type BookAccount = {
  /**
   * 帳簿の中での科目の識別子（acct:<科目 id> / bank:<口座 id> / card:<カード id> / owner:<種類> /
   * asset:<固定資産 id> / loan:<借入金 id> / stock:<期首か期末>）
   */
  key: string;
  code: string;
  name: string;
  category: BookCategory;
  /** 補助科目（普通預金・預け金の口座やカードの名前） */
  sub: string | null;
};

export type BookLine = { key: string; side: "debit" | "credit"; amount: number };

export type AutoJournal = {
  /** 年度の中の通し番号（日付順） */
  no: number;
  /** YYYY-MM-DD */
  date: string;
  description: string;
  /** 作った元: 明細・振替やチャージの組・明細でない実績の行・既存の仕訳・台帳・期首 */
  source: "entry" | "pair" | "record" | "journal" | "opening" | Posting["source"];
  /** 元の行の id（明細・実績の行・仕訳。期首は null） */
  refId: number | null;
  lines: BookLine[];
};

export type AccountRef = { id: number; code: string; name: string; category: string };

export type MoneySource =
  | { type: "cash" }
  | { type: "bank"; id: number; name: string; businessUse: boolean }
  | { type: "card"; id: number; name: string; cardType: string; businessUse: boolean };

export type AutoEntryInput = {
  id: number;
  date: string;
  description: string;
  account: AccountRef | null;
  /** 実績の額（financial_records.amount。科目の自然な増加側が正） */
  amount: number;
  /** +入金 / −出金 */
  flow: number;
  businessUse: boolean;
  businessRatio: number | null;
  source: MoneySource;
  /** 振替・チャージの組の識別子（transferGroupId または chargeGroupId） */
  pairId: string | null;
};

export type AutoRecordInput = {
  id: number;
  /** その月の末日（明細でない行は日付を持たない） */
  date: string;
  account: AccountRef;
  amount: number;
  journalEntryId: number | null;
};

export type AutoJournalInput = {
  id: number;
  date: string;
  description: string;
  /** 実績の行が結び付いている（仕訳から実績に入った）か */
  linked: boolean;
  lines: { account: AccountRef; side: "debit" | "credit"; amount: number }[];
};

export type AutoOpeningInput = { source: MoneySource; balance: number };

/** 事業主貸・事業主借・元入金・普通預金・預け金が科目にあれば使う（同じ名前・区分の科目が 1 つだけのとき） */
export type OwnAccounts = Partial<
  Record<"draw" | "contribution" | "capital" | "deposit" | "prepaid", AccountRef>
>;

export type AutoBookInput = {
  /** 年度の初日（YYYY-MM-DD）。期首の仕訳の日付 */
  startDate: string;
  entries: AutoEntryInput[];
  records: AutoRecordInput[];
  journals: AutoJournalInput[];
  openings: AutoOpeningInput[];
  /** 台帳から入れる仕訳と、その前年からの残高 */
  postings?: Posting[];
  carried?: CarriedBalance[];
  /** 前年までの仕訳と明細から繰り越す、資産・負債の科目の残高 */
  carriedAccounts?: CarriedBalance[];
  own: OwnAccounts;
};

export type AutoBook = {
  journals: AutoJournal[];
  accounts: Map<string, BookAccount>;
  /** 事業主貸・事業主借・元入金の科目の識別子（貸借対照表で資本の側に分けるため） */
  owner: Record<OwnerKind, string>;
  /** 含めなかった仕訳（損益の科目を含むが実績に入っていないもの、発生が帳簿に無い売掛金・買掛金の消込） */
  skippedJournals: { id: number; date: string; description: string }[];
};

type OwnerKind = "draw" | "contribution" | "capital";

const PL_CATEGORIES = new Set(["REVENUE", "COGS", "EXPENSE", "PROFIT"]);
const SETTLED_ACCOUNT_CODES = new Set<string>([AR_ACCOUNT_CODE, AP_ACCOUNT_CODE]);
const DEBIT_NATURAL = new Set<string>(["ASSET", "EXPENSE", "COGS"]);

/** 科目の区分の自然な増加側 */
export function naturalSide(category: string): "debit" | "credit" {
  return DEBIT_NATURAL.has(category) ? "debit" : "credit";
}

const opposite = (side: "debit" | "credit") => (side === "debit" ? "credit" : "debit");

export const bookAccountOf = (a: AccountRef): BookAccount => ({
  key: `acct:${a.id}`,
  code: a.code,
  name: a.name,
  category: toBookCategory(a.category),
  sub: null,
});

/** 科目の自然な増加側を正にした額 */
const naturalAmount = (l: { account: AccountRef; side: "debit" | "credit"; amount: number }) =>
  l.side === naturalSide(l.account.category) ? l.amount : -l.amount;

const hasPl = (j: AutoJournalInput) => j.lines.some((l) => PL_CATEGORIES.has(l.account.category));

/** 仕訳の一覧の中で、発生（売掛金の借方・買掛金の貸方）が立っている売掛金・買掛金の科目 */
const accruedAccounts = (journals: AutoJournalInput[]) =>
  new Set(
    journals
      .flatMap((j) => j.lines)
      .filter((l) => SETTLED_ACCOUNT_CODES.has(l.account.code) && naturalAmount(l) > 0)
      .map((l) => l.account.id),
  );

/** 発生が帳簿に無い売掛金・買掛金を減らす仕訳か */
const settlesUnknown = (j: AutoJournalInput, accrued: Set<number>) =>
  j.lines.some(
    (l) =>
      SETTLED_ACCOUNT_CODES.has(l.account.code) &&
      naturalAmount(l) < 0 &&
      !accrued.has(l.account.id),
  );

/**
 * 仕訳の無い損益の実績の行に、同じ科目・同じ額の行を持つ仕訳（減価償却など）を 1 つずつ当てる
 * （実績の行の id → 仕訳）。unlinked は実績の行と結び付いていない仕訳。
 */
function matchJournals(
  records: Pick<AutoRecordInput, "id" | "account" | "amount" | "journalEntryId">[],
  unlinked: AutoJournalInput[],
): Map<number, AutoJournalInput> {
  const matched = new Map<number, AutoJournalInput>();
  const used = new Set<number>();
  for (const r of records) {
    if (r.journalEntryId !== null || !PL_CATEGORIES.has(r.account.category)) continue;
    const match = unlinked.find(
      (j) =>
        !used.has(j.id) &&
        j.lines.some((l) => l.account.id === r.account.id && naturalAmount(l) === r.amount),
    );
    if (!match) continue;
    used.add(match.id);
    matched.set(r.id, match);
  }
  return matched;
}

/**
 * 前年までの仕訳から、資産・負債の科目の残高を繰り越す。年ごとに、その年の帳簿と同じ決まりで仕訳を選ぶ
 * （records は前年までの、仕訳の無い損益の実績の行）。減価償却の仕訳の累計額は、固定資産の台帳から繰り越すので除く。
 */
export function carryJournals(
  journals: AutoJournalInput[],
  records: AutoRecordInput[],
): CarriedBalance[] {
  const carried = new Map<number, CarriedBalance>();
  const years = [...new Set(journals.map((j) => j.date.slice(0, 4)))].sort();
  for (const year of years) {
    const ofYear = journals.filter((j) => j.date.startsWith(year));
    const matched = new Set(
      matchJournals(
        records.filter((r) => r.date.startsWith(year)),
        ofYear.filter((j) => !j.linked),
      ).values(),
    );
    const booked = ofYear.filter((j) => j.linked || matched.has(j) || !hasPl(j));
    const accrued = accruedAccounts(booked);
    for (const [id, c] of carried) if (c.balance > 0) accrued.add(id);
    for (const j of booked) {
      if (!j.linked && !matched.has(j) && settlesUnknown(j, accrued)) continue;
      for (const l of j.lines) {
        if (l.account.category !== "ASSET" && l.account.category !== "LIABILITY") continue;
        if (matched.has(j) && l.account.code === ACCUMULATED_DEPRECIATION_ACCOUNT_CODE) continue;
        const entry = carried.get(l.account.id) ?? {
          account: bookAccountOf(l.account),
          balance: 0,
        };
        entry.balance += naturalAmount(l);
        carried.set(l.account.id, entry);
      }
    }
  }
  return [...carried.values()];
}

/** 事業用の口座・電子マネー等か（帳簿に残高を持つ出どころ）。クレジットカードは事業主借で受けるので持たない */
export function isBookSource(source: MoneySource): boolean {
  if (source.type === "cash") return false;
  if (source.type === "bank") return source.businessUse;
  return source.businessUse && source.cardType !== "CREDIT_CARD";
}

export function buildAutoBook(input: AutoBookInput): AutoBook {
  const accounts = new Map<string, BookAccount>();
  const register = (a: BookAccount) => {
    if (!accounts.has(a.key)) accounts.set(a.key, a);
    return a.key;
  };
  const realKey = (a: AccountRef) => register(bookAccountOf(a));
  const ownerAccount = (kind: OwnerKind) => {
    const real = input.own[kind];
    return real ? bookAccountOf(real) : OWNER_ACCOUNTS[kind];
  };
  const ownKey = (kind: OwnerKind) => register(ownerAccount(kind));
  const owner = {
    draw: ownerAccount("draw").key,
    contribution: ownerAccount("contribution").key,
    capital: ownerAccount("capital").key,
  };
  const sourceKey = (source: MoneySource) => {
    if (source.type === "cash") throw new Error("現金は帳簿に残高を持たない");
    const key = `${source.type}:${source.id}`;
    if (!accounts.has(key)) {
      const real = source.type === "bank" ? input.own.deposit : input.own.prepaid;
      accounts.set(key, {
        key,
        code: real?.code ?? (source.type === "bank" ? "1100" : "1160"),
        name: real?.name ?? (source.type === "bank" ? "普通預金" : "預け金"),
        category: "ASSET",
        sub: source.name,
      });
    }
    return key;
  };

  /** 符号付きの額を、正なら自然な側・負なら反対側の行にする */
  const signedLine = (account: AccountRef, signed: number): BookLine | null => {
    if (signed === 0) return null;
    const side = naturalSide(account.category);
    return signed > 0
      ? { key: realKey(account), side, amount: signed }
      : { key: realKey(account), side: opposite(side), amount: -signed };
  };
  const moneyLine = (source: MoneySource, flow: number): BookLine | null =>
    flow === 0
      ? null
      : { key: sourceKey(source), side: flow > 0 ? "debit" : "credit", amount: Math.abs(flow) };

  /** 借方と貸方の差を埋める行を足す（借方が足りなければ drawKey、貸方が足りなければ creditKey） */
  const balanced = (lines: BookLine[], drawKey: () => string, creditKey: () => string) => {
    const diff = lines.reduce((s, l) => s + (l.side === "debit" ? l.amount : -l.amount), 0);
    const rounded = Math.round(diff * 100) / 100;
    if (rounded < 0) lines.push({ key: drawKey(), side: "debit", amount: -rounded });
    if (rounded > 0) lines.push({ key: creditKey(), side: "credit", amount: rounded });
    return lines;
  };
  const withOwner = (lines: BookLine[]) =>
    balanced(
      lines,
      () => ownKey("draw"),
      () => ownKey("contribution"),
    );

  const out: Omit<AutoJournal, "no">[] = [];

  // 期首: 事業用の口座・電子マネー等の残高と、前年から繰り越す資産・負債の残高を元入金に
  const pushOpening = (label: string, line: BookLine) => {
    const capital = () => ownKey("capital");
    out.push({
      date: input.startDate,
      description: `期首残高（${label}）`,
      source: "opening",
      refId: null,
      lines: balanced([line], capital, capital),
    });
  };
  for (const o of input.openings) {
    if (!isBookSource(o.source) || o.balance === 0) continue;
    pushOpening(o.source.type === "cash" ? "現金" : o.source.name, moneyLine(o.source, o.balance)!);
  }
  const carriedAccounts = input.carriedAccounts ?? [];
  const carried = new Map<string, CarriedBalance>();
  for (const c of [...carriedAccounts, ...(input.carried ?? [])]) {
    // 事業主貸・事業主借・元入金の残高は、翌年の元入金にまとまる（差として元入金に入る）
    if (Object.values(owner).includes(c.account.key)) continue;
    const sum = (carried.get(c.account.key)?.balance ?? 0) + c.balance;
    carried.set(c.account.key, { account: c.account, balance: Math.round(sum * 100) / 100 });
  }
  for (const { account, balance } of [...carried.values()].sort((a, b) =>
    compareBookAccounts(a.account, b.account),
  )) {
    if (balance === 0) continue;
    const natural = naturalSide(account.category);
    pushOpening(account.sub ? `${account.name}・${account.sub}` : account.name, {
      key: register(account),
      side: balance > 0 ? natural : opposite(natural),
      amount: Math.abs(balance),
    });
  }

  // 台帳から入れる仕訳
  for (const p of input.postings ?? []) {
    const lines = p.lines
      .filter((l) => l.amount !== 0)
      .map((l) => ({ key: register(l.account), side: l.side, amount: l.amount }));
    if (lines.length === 0) continue;
    out.push({ ...p, lines: withOwner(lines) });
  }

  // 明細（振替・チャージの組は組ごとに 1 本）
  const pairs = new Map<string, AutoEntryInput[]>();
  for (const e of input.entries) {
    if (e.pairId) {
      pairs.set(e.pairId, [...(pairs.get(e.pairId) ?? []), e]);
      continue;
    }
    const lines: BookLine[] = [];
    if (e.businessUse && e.businessRatio !== null && e.account) {
      const l = signedLine(e.account, businessPortion(e.amount, e.businessRatio));
      if (l) lines.push(l);
    }
    if (isBookSource(e.source)) {
      const l = moneyLine(e.source, e.flow);
      if (l) lines.push(l);
    }
    if (lines.length === 0) continue;
    out.push({
      date: e.date,
      description: e.description,
      source: "entry",
      refId: e.id,
      lines: withOwner(lines),
    });
  }
  for (const legs of pairs.values()) {
    const lines = legs
      .filter((e) => isBookSource(e.source))
      .map((e) => moneyLine(e.source, e.flow))
      .filter((l): l is BookLine => l !== null);
    if (lines.length === 0) continue;
    const first = [...legs].sort((a, b) => a.flow - b.flow || a.id - b.id)[0];
    out.push({
      date: first.date,
      description: first.description,
      source: "pair",
      refId: first.id,
      lines: withOwner(lines),
    });
  }

  // 明細でない実績の行と、既存の仕訳
  const journalLines = (j: AutoJournalInput): BookLine[] =>
    j.lines.map((l) => ({ key: realKey(l.account), side: l.side, amount: l.amount }));
  const usedJournals = new Set<number>();
  const unlinked = input.journals.filter((j) => !j.linked);
  for (const j of input.journals.filter((j) => j.linked)) {
    usedJournals.add(j.id);
    out.push({
      date: j.date,
      description: j.description,
      source: "journal",
      refId: j.id,
      lines: journalLines(j),
    });
  }
  const matched = matchJournals(input.records, unlinked);
  for (const r of input.records) {
    if (r.journalEntryId !== null || !PL_CATEGORIES.has(r.account.category)) continue;
    // 同じ科目・同じ額の仕訳（減価償却など）があればそれを使う
    const match = matched.get(r.id);
    if (match) {
      usedJournals.add(match.id);
      out.push({
        date: match.date,
        description: match.description,
        source: "journal",
        refId: match.id,
        lines: journalLines(match),
      });
      continue;
    }
    const line = signedLine(r.account, r.amount);
    if (!line) continue;
    out.push({
      date: r.date,
      description: `${r.account.name}（実績の直接入力）`,
      source: "record",
      refId: r.id,
      lines: withOwner([line]),
    });
  }
  const skippedJournals: AutoBook["skippedJournals"] = [];
  const accrued = accruedAccounts(
    input.journals.filter((j) => usedJournals.has(j.id) || !hasPl(j)),
  );
  for (const c of carriedAccounts) {
    if (c.balance > 0) accrued.add(Number(c.account.key.slice("acct:".length)));
  }
  for (const j of unlinked) {
    if (usedJournals.has(j.id)) continue;
    if (hasPl(j) || settlesUnknown(j, accrued)) {
      skippedJournals.push({ id: j.id, date: j.date, description: j.description });
      continue;
    }
    out.push({
      date: j.date,
      description: j.description,
      source: "journal",
      refId: j.id,
      lines: journalLines(j),
    });
  }

  const SOURCE_ORDER = {
    opening: 0,
    asset: 1,
    loan: 2,
    bill: 3,
    journal: 4,
    record: 5,
    entry: 6,
    pair: 7,
    inventory: 8,
  } as const;
  out.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] ||
      (a.refId ?? 0) - (b.refId ?? 0),
  );
  return {
    journals: out.map((j, i) => ({ ...j, no: i + 1 })),
    accounts,
    owner,
    skippedJournals,
  };
}

const OWNER_ACCOUNTS: Record<OwnerKind, BookAccount> = {
  draw: { key: "owner:draw", code: "1900", name: "事業主貸", category: "ASSET", sub: null },
  contribution: {
    key: "owner:contribution",
    code: "3900",
    name: "事業主借",
    category: "CAPITAL",
    sub: null,
  },
  capital: { key: "owner:capital", code: "3950", name: "元入金", category: "CAPITAL", sub: null },
};

function toBookCategory(category: string): BookCategory {
  switch (category) {
    case "ASSET":
    case "LIABILITY":
    case "REVENUE":
    case "COGS":
    case "EXPENSE":
    case "PROFIT":
      return category;
    default:
      return "OTHER";
  }
}

// ── 総勘定元帳・試算表 ───────────────────────────────────────────

/** 帳簿の科目の並び（コード順、同じコードは補助科目の名前順） */
export function compareBookAccounts(a: BookAccount, b: BookAccount): number {
  return a.code.localeCompare(b.code) || (a.sub ?? "").localeCompare(b.sub ?? "");
}

export type BookLedger = {
  account: BookAccount;
  rows: {
    date: string;
    no: number;
    description: string;
    debit: number;
    credit: number;
    /** 科目の自然な側で見た残高（資産・費用は借方 − 貸方、それ以外は貸方 − 借方） */
    balance: number;
  }[];
  totalDebit: number;
  totalCredit: number;
  balance: number;
};

export function buildLedgers(book: AutoBook): BookLedger[] {
  const byKey = new Map<string, BookLedger>();
  for (const j of book.journals) {
    for (const l of j.lines) {
      const account = book.accounts.get(l.key)!;
      let ledger = byKey.get(l.key);
      if (!ledger) {
        ledger = { account, rows: [], totalDebit: 0, totalCredit: 0, balance: 0 };
        byKey.set(l.key, ledger);
      }
      const debit = l.side === "debit" ? l.amount : 0;
      const credit = l.side === "credit" ? l.amount : 0;
      ledger.totalDebit += debit;
      ledger.totalCredit += credit;
      ledger.balance += naturalSide(account.category) === "debit" ? debit - credit : credit - debit;
      ledger.rows.push({
        date: j.date,
        no: j.no,
        description: j.description,
        debit,
        credit,
        balance: ledger.balance,
      });
    }
  }
  return [...byKey.values()].sort((a, b) => compareBookAccounts(a.account, b.account));
}

export type TrialBalance = {
  rows: { account: BookAccount; debit: number; credit: number; balance: number }[];
  totalDebit: number;
  totalCredit: number;
  /** 損益の科目から求めた所得（収入 − 原価 − 経費）。決算書の所得と一致する */
  income: number;
};

export function buildTrialBalance(book: AutoBook): TrialBalance {
  const ledgers = buildLedgers(book);
  const rows = ledgers.map((l) => ({
    account: l.account,
    debit: l.totalDebit,
    credit: l.totalCredit,
    balance: l.balance,
  }));
  const sumOf = (category: BookCategory) =>
    rows.filter((r) => r.account.category === category).reduce((s, r) => s + r.balance, 0);
  return {
    rows,
    totalDebit: rows.reduce((s, r) => s + r.debit, 0),
    totalCredit: rows.reduce((s, r) => s + r.credit, 0),
    income: sumOf("REVENUE") - sumOf("COGS") - sumOf("EXPENSE"),
  };
}
