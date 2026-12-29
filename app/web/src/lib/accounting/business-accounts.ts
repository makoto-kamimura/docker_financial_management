import type { AccountCategory } from "@prisma/client";

// 個人事業主・法人の帳簿で、アプリがコードで探して使う勘定科目。
// 売掛金・買掛金・棚卸・減価償却は、これらの科目が無いと記帳できないので、テナントを作るときに
// 家計の既定科目と一緒に登録する（lib/accounting/default-accounts.ts）。

export const AR_ACCOUNT_CODE = "1300"; // 売掛金
export const AP_ACCOUNT_CODE = "3000"; // 買掛金
export const ACCUMULATED_DEPRECIATION_ACCOUNT_CODE = "2400"; // 減価償却累計額（資産のマイナス）

export const BUSINESS_ACCOUNTS_SEED = [
  { code: "1000", name: "現金", category: "ASSET" },
  { code: "1100", name: "普通預金", category: "ASSET" },
  { code: AR_ACCOUNT_CODE, name: "売掛金", category: "ASSET" },
  { code: "1400", name: "棚卸資産", category: "ASSET" },
  { code: ACCUMULATED_DEPRECIATION_ACCOUNT_CODE, name: "減価償却累計額", category: "ASSET" },
  { code: AP_ACCOUNT_CODE, name: "買掛金", category: "LIABILITY" },
  { code: "4000", name: "売上高", category: "REVENUE" },
  { code: "5000", name: "仕入高", category: "COGS" },
  { code: "7600", name: "減価償却費", category: "EXPENSE" },
] as const satisfies readonly { code: string; name: string; category: AccountCategory }[];

export const BUSINESS_ACCOUNT_CODES: string[] = BUSINESS_ACCOUNTS_SEED.map((a) => a.code);
