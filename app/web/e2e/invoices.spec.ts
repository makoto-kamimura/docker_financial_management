import { expect, test } from "@playwright/test";

// インボイスの作成 → 発行 → 印刷 → 入金と、仕訳テンプレートの科目の選択の E2E。
// DB の migrate + seed が前提。ログインは e2e/auth.setup.ts で 1 回だけ行い、保存したセッションを使う。
// どちらの画面も家計のメニューには無い（開くとダッシュボードへ戻る）ので、表示モードを法人にしておく。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("viewMode", "corporate"));
});

test("インボイスを発行して印刷の画面を開き、入金を登録すると入金済みになる", async ({
  page,
  context,
}) => {
  const customer = `E2E取引先 ${Date.now()}`;
  await page.goto("/invoices");
  const created = await page.request.post("/api/invoices", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      customerName: customer,
      issueDate: "2026-04-01",
      dueDate: "2026-04-30",
      lines: [
        { description: "品A", quantity: 1, unitPrice: 1000, taxRate: 0.1 },
        { description: "品B", quantity: 2, unitPrice: 500, taxRate: 0.08 },
      ],
    },
  });
  expect(created.status()).toBe(201);
  await page.reload();

  const row = page.getByRole("row", { name: new RegExp(customer) });
  await row.getByRole("button", { name: "発行" }).click();
  await expect(row.getByText("発行済み")).toBeVisible();

  const popup = context.waitForEvent("page");
  await row.getByRole("button", { name: "印刷" }).click();
  const print = await popup;
  await expect(print.getByText(`${customer} 御中`)).toBeVisible();
  await expect(print.getByRole("row", { name: "10% ¥1,000 ¥100" })).toBeVisible();
  await expect(print.getByRole("row", { name: "8% ¥1,000 ¥80" })).toBeVisible();
  await expect(print.getByText("ご請求金額（税込）: ¥2,180")).toBeVisible();
  await print.close();

  await row.getByRole("button", { name: "入金" }).click();
  await page.getByRole("button", { name: "入金確定" }).click();
  await expect(row.getByText("入金済み")).toBeVisible();
});

test("仕訳テンプレートの追加で、科目を選べる", async ({ page }) => {
  await page.goto("/journal-templates");
  await page.getByRole("button", { name: "テンプレート追加" }).click();
  const account = page.getByRole("combobox").filter({ hasText: "科目選択" }).first();
  await expect(account.locator("option").nth(1)).toBeAttached();
});

test("仕訳帳で仕訳テンプレートを選ぶと、摘要と明細に入る", async ({ page }) => {
  await page.goto("/journals");
  const { data: accounts } = await (await page.request.get("/api/accounts")).json();
  const pick = (category: string) =>
    accounts.find((a: { category: string }) => a.category === category);
  // 借方に負債を置く（返済の仕訳）。入力欄の借方の候補には無い区分でも、選ばれた状態で出る
  const [liability, asset] = [pick("LIABILITY"), pick("ASSET")];
  const name = `E2E返済 ${Date.now()}`;
  const created = await page.request.post("/api/journal-templates", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      name,
      lines: [
        { side: "debit", accountId: liability.id, amount: 30000 },
        { side: "credit", accountId: asset.id, note: "引き落とし" },
      ],
    },
  });
  expect(created.status()).toBe(201);

  await page.getByRole("button", { name: "新規仕訳" }).click();
  await page.getByLabel("テンプレートから入力").selectOption({ label: name });
  await expect(page.getByLabel("摘要 *")).toHaveValue(name);
  const debit = page.getByRole("row", { name: /借方/ });
  const credit = page.getByRole("row", { name: /貸方/ });
  await expect(debit.getByRole("combobox")).toHaveValue(String(liability.id));
  await expect(debit.getByRole("spinbutton")).toHaveValue("30000");
  await expect(credit.getByRole("combobox")).toHaveValue(String(asset.id));
  await expect(credit.getByRole("spinbutton")).toHaveValue(""); // 金額を決めていない行は空欄
  await expect(credit.getByRole("textbox")).toHaveValue("引き落とし");
});
