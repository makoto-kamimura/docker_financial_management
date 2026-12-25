// 適格請求書（インボイス）の消費税の計算。
// 税率ごとに対象額を合計してから、消費税の端数を 1 回だけ丸める（1 つの請求書で、税率ごとに 1 回）。

export type InvoiceTaxLine = { amount: number; taxRate: number };
export type InvoiceTaxGroup = { taxRate: number; subtotal: number; tax: number };

/** 軽減税率（8%）。印刷では明細に印を付ける */
export const REDUCED_TAX_RATE = 0.08;

/** 税率ごとの対象額と消費税額（税率の高い順） */
export function invoiceTaxGroups(lines: InvoiceTaxLine[]): InvoiceTaxGroup[] {
  const subtotals = new Map<number, number>();
  for (const l of lines) subtotals.set(l.taxRate, (subtotals.get(l.taxRate) ?? 0) + l.amount);
  return [...subtotals]
    .sort(([a], [b]) => b - a)
    .map(([taxRate, subtotal]) => ({ taxRate, subtotal, tax: Math.round(subtotal * taxRate) }));
}

/**
 * 保存済みの消費税額に内訳を合わせる。
 * 以前は全部の税率をまとめて丸めていたので、税率の混ざった請求書では内訳の合計と 1 円ずれることがある。
 * 請求額は変えられないので、差は課税の対象額がいちばん大きい税率に入れる。
 */
export function invoiceTaxGroupsFor(lines: InvoiceTaxLine[], taxAmount: number): InvoiceTaxGroup[] {
  const groups = invoiceTaxGroups(lines);
  const diff = taxAmount - groups.reduce((s, g) => s + g.tax, 0);
  const taxed = groups.filter((g) => g.taxRate > 0).sort((a, b) => b.subtotal - a.subtotal)[0];
  if (diff === 0 || !taxed) return groups;
  return groups.map((g) => (g === taxed ? { ...g, tax: g.tax + diff } : g));
}

/**
 * 請求書に載せる発行者の名前。法人はテナントの名前、個人事業主は屋号と氏名（どちらも無ければテナントの名前）
 */
export function invoiceIssuerName(
  tenant: { type: string; name: string },
  profile: { tradeName: string | null; ownerName: string } | null,
): string {
  if (tenant.type === "CORPORATION") return tenant.name;
  const parts = [profile?.tradeName, profile?.ownerName].filter((s) => s && s.trim() !== "");
  return parts.length > 0 ? parts.join("　") : tenant.name;
}
