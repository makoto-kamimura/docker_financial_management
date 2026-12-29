// 買掛金（仕入先への未払い）と売掛金（得意先からの未入金）は、同じ画面で言葉だけを変えて扱う。

import { LEDGER_HELP } from "@/lib/shared/help-texts";

export type BillKind = "payable" | "receivable";

export type Bill = {
  id: number;
  /** 買掛金だけ */
  supplierName?: string;
  /** 売掛金だけ */
  customerName?: string;
  description: string;
  amount: number | string;
  issueDate: string;
  dueDate: string;
  status: string;
  paidOn: string | null;
};

export const BILL_KINDS = {
  payable: {
    /** API の場所と、読み込んだ一覧のキー */
    path: "payables",
    /** 支払・入金のあとに読み直す一覧 */
    paidKeys: ["payables"],
    partnerKey: "supplierName",
    name: "買掛金",
    lead: "仕入先請求書・支払管理（F011）",
    partner: "仕入先",
    partnerPlaceholder: "△△卸売株式会社",
    descriptionPlaceholder: "6月分仕入",
    issueDate: "請求書受取日",
    issueDateShort: "受取日",
    open: "未払",
    paid: "支払済",
    pay: "支払",
    accountLabel: "支払口座",
    journal: (account: string) => `借方 買掛金 / 貸方 ${account}`,
    /** 個人事業主モードで出す案内 */
    soleHelp: LEDGER_HELP.payable,
  },
  receivable: {
    path: "receivables",
    // インボイスから作った売掛金なら、インボイスも入金済みになる
    paidKeys: ["receivables", "invoices"],
    partnerKey: "customerName",
    name: "売掛金",
    lead: "請求書発行・入金管理（F010）",
    partner: "得意先",
    partnerPlaceholder: "○○株式会社",
    descriptionPlaceholder: "6月分コンサルティング費用",
    issueDate: "請求日",
    issueDateShort: "請求日",
    open: "未入金",
    paid: "入金済",
    pay: "入金",
    accountLabel: "入金先口座",
    journal: (account: string) => `借方 ${account} / 貸方 売掛金`,
    soleHelp: LEDGER_HELP.receivable,
  },
} as const;
