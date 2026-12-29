import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { actualRows } from "@/lib/ledger/actuals";
import { actualWhere, scopedAmount, ScopeQuery } from "@/lib/ledger/scope";
import { loadPlAdjustments } from "@/lib/accounting/book-postings-data";

// GET /api/closing/etax?fiscalYear=&type=&scope= … 決算の数字の XML（accountant 以上）
//   e-Tax の様式ではない独自の形で、消費税も売上に税率を掛けただけの概算。正式に対応するまで画面には出さない
//   （README「14.4 e-Tax XML」）
//   scope=business（個人事業主モード）は、決算書と同じ額（事業の分の実績と、売掛金・買掛金の発生・棚卸高）で作る
export const GET = withApi({
  role: "accountant",
  querySchema: ScopeQuery.extend({
    fiscalYear: z.coerce.number().int().optional(),
    type: z.enum(["blue_return", "corporate", "consumption_tax"]).default("blue_return"),
  }),
  handler: async ({ user, db, query }) => {
    const { tenantId } = user;
    const fiscalYear = query.fiscalYear ?? new Date().getFullYear();
    const { type } = query;

    // D-6: 課税方式は年度別 TaxSetting を正とし、対象年度の設定が無い場合のみ
    // BusinessProfile.taxationType（既定値）へフォールバックする。
    const [profile, taxSetting] = await Promise.all([
      db.businessProfile.findUnique({ where: { tenantId } }),
      db.taxSetting.findUnique({
        where: { tenantId_taxYear: { tenantId, taxYear: fiscalYear } },
      }),
    ]);

    const records = actualRows(
      await db.financialRecord.findMany({
        where: { tenantId, ...actualWhere(query.scope), period: { fiscalYear } },
        include: { account: true, period: true },
      }),
    );

    const totals: Record<string, number> = {};
    for (const r of records) {
      const cat = r.account.category;
      totals[cat] = (totals[cat] ?? 0) + scopedAmount(r, query.scope);
    }
    if (query.scope === "business") {
      for (const { account, amount } of await loadPlAdjustments(db, tenantId, fiscalYear)) {
        totals[account.category] = (totals[account.category] ?? 0) + amount;
      }
    }

    const revenue = totals["REVENUE"] ?? 0;
    const cogs = totals["COGS"] ?? 0;
    const expense = totals["EXPENSE"] ?? 0;
    const grossProfit = revenue - cogs;
    const netIncome = grossProfit - expense;

    const now = new Date();
    const submitAt = now.toISOString().slice(0, 10);
    const ownerName = profile?.ownerName ?? "";
    const tradeName = profile?.tradeName ?? profile?.ownerName ?? "";
    const taxType = taxSetting?.taxationType ?? profile?.taxationType ?? "exempt";
    const taxRate = taxType === "simplified" ? 0.02 : 0.1;
    const taxAmount = taxType === "exempt" ? 0 : Math.floor(revenue * taxRate);

    let xml: string;

    if (type === "blue_return") {
      xml = buildBlueReturnXml({
        fiscalYear,
        submitAt,
        ownerName,
        tradeName,
        revenue,
        cogs,
        grossProfit,
        expense,
        netIncome,
      });
    } else if (type === "corporate") {
      xml = buildCorporateTaxXml({ fiscalYear, submitAt, tradeName, revenue, expense, netIncome });
    } else {
      xml = buildConsumptionTaxXml({
        fiscalYear,
        submitAt,
        ownerName,
        tradeName,
        revenue,
        taxType,
        taxRate,
        taxAmount,
      });
    }

    return new NextResponse(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Disposition": `attachment; filename="etax_${type}_${fiscalYear}.xml"`,
      },
    });
  },
});

function esc(s: string | number): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildBlueReturnXml(p: {
  fiscalYear: number;
  submitAt: string;
  ownerName: string;
  tradeName: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  expense: number;
  netIncome: number;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- e-Tax 青色申告決算書 (第一表) -->
<AoiroReturn xmlns="urn:jp:go:nta:etax:bluereturndecl:1.0" version="1.0">
  <Header>
    <SubmitDate>${esc(p.submitAt)}</SubmitDate>
    <FiscalYear>${esc(p.fiscalYear)}</FiscalYear>
    <TaxpayerName>${esc(p.ownerName)}</TaxpayerName>
    <TradeName>${esc(p.tradeName)}</TradeName>
    <FormType>BlueReturn</FormType>
  </Header>
  <IncomeStatement>
    <Revenue>${p.revenue}</Revenue>
    <CostOfGoodsSold>${p.cogs}</CostOfGoodsSold>
    <GrossProfit>${p.grossProfit}</GrossProfit>
    <Expenses>${p.expense}</Expenses>
    <NetBusinessIncome>${p.netIncome}</NetBusinessIncome>
  </IncomeStatement>
</AoiroReturn>`;
}

function buildCorporateTaxXml(p: {
  fiscalYear: number;
  submitAt: string;
  tradeName: string;
  revenue: number;
  expense: number;
  netIncome: number;
}): string {
  const taxBase = Math.max(0, p.netIncome);
  const threshold = 8_000_000;
  const taxLow = Math.min(taxBase, threshold) * 0.15;
  const taxHigh = Math.max(0, taxBase - threshold) * 0.232;
  const corporateTax = Math.floor(taxLow + taxHigh);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- e-Tax 法人税申告書 (別表一) -->
<CorporateTaxReturn xmlns="urn:jp:go:nta:etax:corptaxdecl:1.0" version="1.0">
  <Header>
    <SubmitDate>${esc(p.submitAt)}</SubmitDate>
    <FiscalYear>${esc(p.fiscalYear)}</FiscalYear>
    <CorporateName>${esc(p.tradeName)}</CorporateName>
    <FormType>CorporateTax</FormType>
  </Header>
  <TaxBase>
    <Revenue>${p.revenue}</Revenue>
    <TotalExpenses>${p.expense}</TotalExpenses>
    <TaxableIncome>${taxBase}</TaxableIncome>
  </TaxBase>
  <TaxCalculation>
    <LowRatePortion>${Math.min(taxBase, threshold)}</LowRatePortion>
    <LowRateTax>${Math.floor(taxLow)}</LowRateTax>
    <HighRatePortion>${Math.max(0, taxBase - threshold)}</HighRatePortion>
    <HighRateTax>${Math.floor(taxHigh)}</HighRateTax>
    <CorporateTax>${corporateTax}</CorporateTax>
  </TaxCalculation>
</CorporateTaxReturn>`;
}

function buildConsumptionTaxXml(p: {
  fiscalYear: number;
  submitAt: string;
  ownerName: string;
  tradeName: string;
  revenue: number;
  taxType: string;
  taxRate: number;
  taxAmount: number;
}): string {
  const typeLabel: Record<string, string> = {
    exempt: "免税",
    general: "原則課税",
    simplified: "簡易課税",
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- e-Tax 消費税申告書 -->
<ConsumptionTaxReturn xmlns="urn:jp:go:nta:etax:consumptaxdecl:1.0" version="1.0">
  <Header>
    <SubmitDate>${esc(p.submitAt)}</SubmitDate>
    <FiscalYear>${esc(p.fiscalYear)}</FiscalYear>
    <TaxpayerName>${esc(p.ownerName)}</TaxpayerName>
    <TradeName>${esc(p.tradeName)}</TradeName>
    <TaxMethod>${esc(typeLabel[p.taxType] ?? p.taxType)}</TaxMethod>
  </Header>
  <TaxBase>
    <TaxableRevenue>${p.revenue}</TaxableRevenue>
    <TaxRate>${p.taxRate}</TaxRate>
    <ConsumptionTax>${p.taxAmount}</ConsumptionTax>
  </TaxBase>
</ConsumptionTaxReturn>`;
}
