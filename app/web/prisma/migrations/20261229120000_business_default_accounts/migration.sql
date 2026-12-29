-- 売掛金・買掛金・棚卸・減価償却の記帳に使う科目を、既存のテナントへ追加する（20261028120000_car_loan_repayment_account と同じ方法）。
-- 新規テナントは lib/accounting/default-accounts.ts から作られるため、既に家庭モード科目（H-*）を
-- 使っている既存テナントへ後から入れる。同じコードがあれば何もしない（再実行しても安全）。
INSERT INTO "accounts" ("tenantId", "code", "name", "category", "soleName", "corporateName", "createdAt", "updatedAt")
SELECT t."id", s."code", s."name", s."category"::"AccountCategory", s."name", s."name", NOW(), NOW()
FROM "tenants" t
CROSS JOIN (
  VALUES
    ('1000', '現金', 'ASSET'),
    ('1100', '普通預金', 'ASSET'),
    ('1300', '売掛金', 'ASSET'),
    ('1400', '棚卸資産', 'ASSET'),
    ('2400', '減価償却累計額', 'ASSET'),
    ('3000', '買掛金', 'LIABILITY'),
    ('4000', '売上高', 'REVENUE'),
    ('5000', '仕入高', 'COGS'),
    ('7600', '減価償却費', 'EXPENSE')
) AS s("code", "name", "category")
WHERE EXISTS (
  SELECT 1 FROM "accounts" a2 WHERE a2."tenantId" = t."id" AND a2."code" LIKE 'H-%'
)
AND NOT EXISTS (
  SELECT 1 FROM "accounts" a WHERE a."tenantId" = t."id" AND a."code" = s."code"
);
