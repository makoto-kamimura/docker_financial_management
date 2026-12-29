// 登録や確定のときにアプリが記録する仕訳の摘要。個人事業主モードの帳簿は台帳から作る（book-postings.ts）ので、
// 同じ内容のこれらの仕訳は、摘要で見分けて帳簿から外す。

const AUTO = "（自動仕訳）";

export const SYSTEM_JOURNAL = {
  issue: { receivable: `売掛金発生${AUTO}`, payable: `買掛金発生${AUTO}` },
  settlement: {
    receivable: (name: string) => `${name} 売掛金入金`,
    payable: (name: string) => `${name} 買掛金支払`,
  },
  inventoryClose: (name: string) => `棚卸確定（${name}）${AUTO}`,
} as const;

/** 台帳から作る仕訳と重なる、発生と棚卸の確定の仕訳か */
export function isIssueOrStockJournal(description: string): boolean {
  return (
    description === SYSTEM_JOURNAL.issue.receivable ||
    description === SYSTEM_JOURNAL.issue.payable ||
    (description.startsWith("棚卸確定（") && description.endsWith(`）${AUTO}`))
  );
}
