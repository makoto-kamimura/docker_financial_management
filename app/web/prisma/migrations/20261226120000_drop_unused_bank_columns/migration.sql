-- 使っていない表と列を消す。
-- 1. recurring_suggestion_dismissals: 「毎月の入出金」の候補で非表示にしたもの。候補の機能は削除済み。
-- 2. bank_accounts.role: 口座の用途。画面でも計算でも使っていない。型 BankAccountRole も消す。

-- DropForeignKey
ALTER TABLE "recurring_suggestion_dismissals" DROP CONSTRAINT "recurring_suggestion_dismissals_bankAccountId_fkey";

-- DropTable
DROP TABLE "recurring_suggestion_dismissals";

-- AlterTable
ALTER TABLE "bank_accounts" DROP COLUMN "role";

-- DropEnum
DROP TYPE "BankAccountRole";
