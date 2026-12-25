// 仕訳テンプレートを、仕訳帳の入力欄の値に直す（画面で使う。DB には触れない）

export type JournalTemplateForInput = {
  name: string;
  description: string | null;
  lines: {
    side: string;
    account: { id: number };
    amount: string | number | null;
    note: string | null;
  }[];
};

export type JournalInputLine = {
  side: "debit" | "credit";
  accountId: number;
  amount: number;
  note: string;
};

const EMPTY = { accountId: 0, amount: 0, note: "" };

/** 金額を決めていない行は 0（空欄）にし、入力する人に任せる。借方・貸方の片方しか無ければ、空の行を足す */
export function linesFromTemplate(template: JournalTemplateForInput): JournalInputLine[] {
  const lines: JournalInputLine[] = template.lines.map((l) => ({
    side: l.side === "credit" ? "credit" : "debit",
    accountId: l.account.id,
    amount: l.amount === null ? 0 : Number(l.amount),
    note: l.note ?? "",
  }));
  for (const side of ["debit", "credit"] as const) {
    if (!lines.some((l) => l.side === side)) lines.push({ side, ...EMPTY });
  }
  return lines;
}

/** 摘要を入れてあればそのまま残す。空なら、テンプレートの説明（無ければ名前）を入れる */
export function descriptionFromTemplate(
  current: string,
  template: JournalTemplateForInput,
): string {
  return current.trim() ? current : template.description?.trim() || template.name;
}
