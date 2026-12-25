import { describe, expect, it } from "vitest";
import { invoiceIssuerName, invoiceTaxGroups, invoiceTaxGroupsFor } from "@/lib/accounting/invoice";

describe("invoiceTaxGroups", () => {
  it("税率ごとに合計してから、消費税を 1 回だけ丸める", () => {
    expect(
      invoiceTaxGroups([
        { amount: 105, taxRate: 0.08 },
        { amount: 1000, taxRate: 0.1 },
        { amount: 104, taxRate: 0.1 },
        { amount: 500, taxRate: 0 },
      ]),
    ).toEqual([
      { taxRate: 0.1, subtotal: 1104, tax: 110 },
      { taxRate: 0.08, subtotal: 105, tax: 8 },
      { taxRate: 0, subtotal: 500, tax: 0 },
    ]);
  });
});

describe("invoiceTaxGroupsFor", () => {
  const lines = [
    { amount: 104, taxRate: 0.1 }, // 10.4 → 10
    { amount: 105, taxRate: 0.08 }, // 8.4 → 8
  ];

  it("保存済みの税額と合っていれば、そのまま", () => {
    expect(invoiceTaxGroupsFor(lines, 18)).toEqual(invoiceTaxGroups(lines));
  });

  it("まとめて丸めた税額（18.8 → 19）との差は、対象額の大きい税率に入れる", () => {
    const groups = invoiceTaxGroupsFor(lines, 19);
    expect(groups.map((g) => g.tax)).toEqual([10, 9]);
  });
});

describe("invoiceIssuerName", () => {
  const profile = { tradeName: "山田商店", ownerName: "山田 太郎" };

  it("法人はテナントの名前、個人事業主は屋号と氏名", () => {
    expect(invoiceIssuerName({ type: "CORPORATION", name: "株式会社山田" }, profile)).toBe(
      "株式会社山田",
    );
    expect(invoiceIssuerName({ type: "SOLE_PROPRIETOR", name: "T" }, profile)).toBe(
      "山田商店　山田 太郎",
    );
  });

  it("事業者の情報が空なら、テナントの名前", () => {
    const tenant = { type: "SOLE_PROPRIETOR", name: "山田家" };
    expect(invoiceIssuerName(tenant, null)).toBe("山田家");
    expect(invoiceIssuerName(tenant, { tradeName: "", ownerName: "" })).toBe("山田家");
  });
});
