/**
 * 個人事業主モードの決算書（貸借対照表）の結合テスト（実 DB 使用）。
 *
 * 作ったままのテナントに 2 年分の取引を入れ、次を確かめる。
 *   - 期首と期末の両方で、左右の合計が一致する
 *   - 前の年の期末の残高が、そのまま翌年の期首になる
 *   - 決算書・試算表・e-Tax・税理士ポータル・控除ページの所得が一致する
 *   - 台帳を直すと、決算書も変わる
 *
 * 借入金の残高は今日までの返済で出すので、年度は過去の年にする。
 * 実行: `npm run test:integration`
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const withCache = vi.hoisted(() =>
  vi.fn(async (_key: string, _ttl: number, fn: () => unknown) => fn()),
);
vi.mock("@/lib/server/redis", () => ({
  withCache,
  invalidateCache: vi.fn().mockResolvedValue(undefined),
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let actingUser: any = null;
vi.mock("@/lib/server/authz", () => ({
  requireRole: vi.fn(async () => ({ user: actingUser })),
}));

import { prisma } from "@/lib/server/prisma";
import { tenantDb } from "@/lib/server/tenant-db";
import { emptyRouteContext } from "@/lib/server/api-handler";
import { createTestEntry } from "@/lib/ledger/test-entries";
import { loadTaxLedger } from "@/lib/tax/ledger";
import { POST as tenantPost } from "../tenants/route";
import { POST as assetPost } from "../fixed-assets/route";
import { POST as depreciatePost } from "../fixed-assets/[id]/depreciate/route";
import { POST as inventoryPost } from "../inventories/route";
import { POST as inventoryClose } from "../inventories/[id]/close/route";
import { POST as receivablePost } from "../receivables/route";
import { DELETE as receivableDelete, PUT as receivablePut } from "../receivables/[id]/route";
import { POST as receivablePay } from "../receivables/[id]/pay/route";
import { POST as payablePost } from "../payables/route";
import { POST as payablePay } from "../payables/[id]/pay/route";
import { GET as autoJournalsGet } from "../journals/auto/route";
import { GET as portalGet } from "../portal/route";
import { GET as trialBalanceGet } from "../reports/trial-balance/route";
import { GET as etaxGet } from "./etax/route";
import { GET as statementsGet } from "./statements/route";

const SUFFIX = `bs_${Date.now()}`;
const Y1 = 2024;
const Y2 = 2025;

function makeReq(method: string, url: string, body?: unknown) {
  return {
    method,
    nextUrl: new URL(url, "http://localhost:3000"),
    json: () => Promise.resolve(body ?? {}),
    text: () => Promise.resolve(JSON.stringify(body ?? {})),
    headers: new Headers({ "Content-Type": "application/json" }),
  } as unknown as import("next/server").NextRequest;
}
type Handler = typeof tenantPost;
/** API を呼んで、成功を確かめて data を返す */
async function call(handler: Handler, method: string, body?: unknown, id?: number, query = "") {
  const res = await handler(
    makeReq(method, `/api/x${query}`, body),
    id === undefined ? emptyRouteContext() : { params: Promise.resolve({ id: String(id) }) },
  );
  const json = await res.json();
  expect(res.status, JSON.stringify(json)).toBeLessThan(300);
  return json.data;
}

type Row = { name: string; opening: number | null; total: number };
type Side = Row[];
const statements = async (year: number, scope = "&scope=business") =>
  (
    await statementsGet(
      makeReq("GET", `/api/closing/statements?year=${year}${scope}`),
      emptyRouteContext(),
    )
  ).json();
const rows = (side: Side) => Object.fromEntries(side.map((r) => [r.name, [r.opening, r.total]]));

let bootTenantId: number;
let tenantId: number;
let bankId: number;
const account: Record<string, { id: number; category: "REVENUE" | "COGS" | "EXPENSE" }> = {};
let lateReceivableId: number;

const entry = (
  date: string,
  flow: number,
  description: string,
  category: (typeof account)[string] | null = null,
  businessRatio: number | null = category ? 100 : null,
) =>
  createTestEntry(
    tenantId,
    { kind: "BANK", accountId: bankId },
    {
      date: new Date(date),
      description,
      flow,
      category,
      business: { businessUse: businessRatio !== null, businessRatio },
    },
  );

const stockTaking = async (date: string, unitPrice: number) => {
  const { id } = await call(inventoryPost, "POST", {
    name: `棚卸 ${date}`,
    inventoryDate: date,
    items: [{ itemName: "商品", quantity: 10, unitPrice }],
  });
  await call(inventoryClose, "POST", undefined, id);
};
const addAsset = async (name: string, acquiredOn: string, cost: number, usefulLife: number) =>
  (
    await call(assetPost, "POST", {
      name,
      acquiredOn,
      acquisitionCost: cost,
      usefulLife,
      method: "straight",
    })
  ).id as number;
const depreciate = (id: number, year: number) =>
  call(depreciatePost, "POST", undefined, id, `?year=${year}`);

beforeAll(async () => {
  bootTenantId = (await prisma.tenant.create({ data: { name: `Boot_${SUFFIX}` } })).id;
  const user = await prisma.user.create({
    data: {
      tenantId: bootTenantId,
      email: `${SUFFIX}@example.com`,
      name: "決算",
      passwordHash: "x",
      role: "admin",
    },
  });
  actingUser = { id: user.id, tenantId: bootTenantId, role: "admin", email: user.email, name: "" };
  tenantId = (await call(tenantPost, "POST", { name: `New_${SUFFIX}` })).id;
  actingUser = { ...actingUser, tenantId };
  for (const code of ["4000", "5000", "H-3005"]) {
    const a = await prisma.account.findUniqueOrThrow({
      where: { tenantId_code: { tenantId, code } },
    });
    account[code] = { id: a.id, category: a.category as "REVENUE" };
  }
  bankId = (
    await prisma.bankAccount.create({
      data: {
        tenantId,
        name: "事業口座",
        bankName: "銀行",
        businessUse: true,
        balanceAdjustment: 1_000_000,
      },
    })
  ).id;

  // 使い始める前からあるもの: 前の年の期末の棚卸 100,000 と、2023 年 7 月に買った PC（償却は計上していない）
  await stockTaking(`${Y1 - 1}-12-31`, 10_000);
  const pc = await addAsset("PC", `${Y1 - 1}-07-01`, 480_000, 4);

  // 1 年目
  await entry(`${Y1}-02-10`, -3_000, "携帯電話", account["H-3005"], 50);
  const early = await call(receivablePost, "POST", {
    customerName: "A社",
    description: "開発",
    amount: 200_000,
    issueDate: `${Y1}-03-31`,
    dueDate: `${Y1}-04-30`,
  });
  await entry(`${Y1}-04-30`, 200_000, "A社", account["4000"]);
  await call(receivablePay, "POST", { paidOn: `${Y1}-04-30`, paidAmount: 200_000 }, early.id);
  const loan = await prisma.loan.create({
    data: {
      tenantId,
      lenderName: "公庫",
      amount: 500_000,
      interestRate: 0.02,
      borrowedOn: new Date(`${Y1}-06-01`),
      repaymentDate: new Date(`${Y1 + 5}-06-01`),
      remainingAmount: 350_000,
      businessUse: true,
    },
  });
  await entry(`${Y1}-06-01`, 500_000, "公庫");
  const car = await addAsset("車", `${Y1}-10-01`, 1_200_000, 6);
  await entry(`${Y1}-10-01`, -1_200_000, "車の代金");
  lateReceivableId = (
    await call(receivablePost, "POST", {
      customerName: "B社",
      description: "保守",
      amount: 300_000,
      issueDate: `${Y1}-11-30`,
      dueDate: `${Y2}-01-31`,
    })
  ).id;
  const payable = await call(payablePost, "POST", {
    supplierName: "仕入先",
    description: "商品",
    amount: 80_000,
    issueDate: `${Y1}-12-20`,
    dueDate: `${Y2}-01-20`,
  });
  await prisma.loanRepayment.createMany({
    data: [
      [`${Y1}-12-25`, 50_000],
      [`${Y2}-12-25`, 100_000],
    ].map(([on, principal]) => ({
      loanId: loan.id,
      repaidOn: new Date(on),
      principal,
      interest: 1_000,
      totalAmount: Number(principal) + 1_000,
    })),
  });
  await entry(`${Y1}-12-25`, -51_000, "公庫 返済");
  await stockTaking(`${Y1}-12-31`, 15_000);
  await depreciate(pc, Y1); // 120,000
  await depreciate(car, Y1); // 1,200,000 × 0.167 × 3/12 = 50,100

  // 2 年目: 前の年の売掛金の入金・買掛金の支払・返済と、期末の棚卸・償却
  await entry(`${Y2}-01-20`, -80_000, "仕入先", account["5000"]);
  await call(payablePay, "POST", { paidOn: `${Y2}-01-20`, paidAmount: 80_000 }, payable.id);
  await entry(`${Y2}-01-31`, 300_000, "B社", account["4000"]);
  await call(
    receivablePay,
    "POST",
    { paidOn: `${Y2}-01-31`, paidAmount: 300_000 },
    lateReceivableId,
  );
  await entry(`${Y2}-12-25`, -101_000, "公庫 返済");
  await stockTaking(`${Y2}-12-31`, 9_000);
  await depreciate(pc, Y2); // 120,000
  await depreciate(car, Y2); // 200,400
});

afterAll(async () => {
  if (tenantId) {
    const where = { tenantId };
    await prisma.financialRecord.deleteMany({ where });
    await prisma.journalEntry.deleteMany({ where });
    await prisma.fixedAsset.deleteMany({ where });
    await prisma.receivable.deleteMany({ where });
    await prisma.payable.deleteMany({ where });
    await prisma.inventory.deleteMany({ where });
    await prisma.loan.deleteMany({ where });
    await prisma.bankAccount.deleteMany({ where });
    await prisma.period.deleteMany({ where });
    await prisma.allocationRule.deleteMany({ where });
    await prisma.account.deleteMany({ where });
    await prisma.auditLog.deleteMany({ where: { userId: actingUser.id } });
    await prisma.tenant.delete({ where: { id: tenantId } });
  }
  await prisma.user.deleteMany({ where: { tenantId: bootTenantId } });
  await prisma.tenant.delete({ where: { id: bootTenantId } });
  await prisma.$disconnect();
});

describe("1 年目の決算書", () => {
  it("損益: 請求した日の売上・仕入と、期首・期末の棚卸高が入る", async () => {
    const { pnl, monthly } = await statements(Y1);
    expect(pnl.revenueTotal).toBe(500_000); // A社 200,000 ＋ B社 300,000（未入金）
    expect(Object.fromEntries(pnl.cogs.map((r: Row) => [r.name, r.total]))).toEqual({
      期首商品棚卸高: 100_000,
      仕入高: 80_000,
      期末商品棚卸高: -150_000,
    });
    expect(pnl.cogsTotal).toBe(30_000);
    expect(pnl.expenseDeductible).toBe(1_500 + 120_000 + 50_100);
    expect(pnl.netIncome).toBe(298_400);
    // 売上は入金した 4 月ではなく、請求した 3 月と 11 月に入る
    expect([3, 4, 11].map((m) => monthly[m].revenue)).toEqual([200_000, 0, 300_000]);
  });

  it("貸借対照表: 期首と期末の残高がそろい、左右の合計が一致する", async () => {
    const { bs } = await statements(Y1);
    expect(rows(bs.sheet.left)).toEqual({
      "普通預金（事業口座）": [1_000_000, 446_000],
      売掛金: [0, 300_000],
      棚卸資産: [100_000, 150_000],
      "有形固定資産（PC）": [480_000, 480_000],
      "有形固定資産（車）": [0, 1_200_000],
      減価償却累計額: [-60_000, -230_100],
      // 家計の分 1,500・車の代金 1,200,000・返済 51,000・借入（明細の側が事業主借）500,000
      事業主貸: [null, 1_752_500],
    });
    expect(rows(bs.sheet.right)).toEqual({
      買掛金: [0, 80_000],
      "借入金（公庫）": [0, 450_000],
      // 車 1,200,000・借入の入金 500,000・返済した元金 50,000
      事業主借: [null, 1_750_000],
      元入金: [1_520_000, 1_520_000],
      青色申告特別控除前の所得金額: [null, 298_400],
    });
    expect(bs.sheet.leftTotal).toEqual(bs.sheet.rightTotal);
    expect(bs.sheet.leftTotal.opening).toBe(1_520_000);
    expect(bs.equity).toBe(1_815_900);
    expect(bs.notices).toHaveLength(2); // 年末に未入金の売掛金と、未払いの買掛金
  });

  it("帳簿は貸借が一致し、台帳と重なる自動の仕訳は入れない", async () => {
    const res = await autoJournalsGet(
      makeReq("GET", `/api/journals/auto?year=${Y1}`),
      emptyRouteContext(),
    );
    const { data, skippedJournals } = await res.json();
    expect(skippedJournals).toEqual([]);
    for (const j of data) {
      const sum = (side: string) =>
        j.lines
          .filter((l: { side: string }) => l.side === side)
          .reduce((s: number, l: { amount: number }) => s + l.amount, 0);
      expect(sum("debit"), j.description).toBe(sum("credit"));
    }
    expect(data.filter((j: { description: string }) => j.description.includes("B社"))).toHaveLength(
      1,
    );
  });
});

describe("2 年目の決算書", () => {
  it("前の年の期末の残高が、そのまま期首になる", async () => {
    const [first, second] = [await statements(Y1), await statements(Y2)];
    const closing = [...first.bs.assets, ...first.bs.liabilities];
    const opening = rows([...second.bs.assets, ...second.bs.liabilities]);
    expect(closing).toHaveLength(8);
    for (const r of closing as Row[]) expect(opening[r.name]?.[0], r.name).toBe(r.total);
    expect(rows(second.bs.sheet.right).元入金).toEqual([first.bs.equity, first.bs.equity]);
    expect(second.bs.sheet.leftTotal).toEqual(second.bs.sheet.rightTotal);
  });

  it("前の年に計上した売上・仕入は、入金・支払の年には入らない", async () => {
    const { pnl, bs } = await statements(Y2);
    expect(pnl.revenueTotal).toBe(0);
    expect(pnl.cogsTotal).toBe(150_000 - 90_000);
    expect(pnl.netIncome).toBe(-60_000 - 320_400);
    expect(rows(bs.sheet.left).売掛金).toEqual([300_000, 0]);
    expect(rows(bs.sheet.right)["借入金（公庫）"]).toEqual([450_000, 350_000]);
    expect(bs.notices).toEqual([]);
  });
});

describe("ほかの画面・台帳の変更", () => {
  it("試算表・e-Tax・税理士ポータル・控除ページの所得が、決算書と一致する", async () => {
    for (const [year, income] of [
      [Y1, 298_400],
      [Y2, -380_400],
    ]) {
      const get = (handler: Handler, url: string) =>
        handler(makeReq("GET", `${url}&scope=business`), emptyRouteContext());
      expect((await statements(year)).pnl.netIncome).toBe(income);
      const tb = await (
        await get(trialBalanceGet, `/api/reports/trial-balance?year=${year}`)
      ).json();
      expect(tb.data.income).toBe(income);
      const portal = await (await get(portalGet, `/api/portal?fiscalYear=${year}`)).json();
      expect(portal.tenants[0].netIncome).toBe(income);
      const xml = await (
        await get(etaxGet, `/api/closing/etax?type=blue_return&fiscalYear=${year}`)
      ).text();
      expect(xml).toContain(`<NetBusinessIncome>${income}</NetBusinessIncome>`);
      const tax = await loadTaxLedger(tenantDb(tenantId), tenantId, year, { sole: true });
      expect(tax.businessIncome).toBe(income);
    }
  });

  it("決算書の印刷に使う値: 月別の仕入・減価償却費の計算・青色申告特別控除", async () => {
    const first = await statements(Y1);
    // 仕入は請求を受けた 12 月。期首（1 月）・期末（12 月）の棚卸高は入らない
    expect([1, 12].map((m) => first.monthly[m].purchase)).toEqual([0, 80_000]);
    expect([1, 12].map((m) => first.monthly[m].cogs)).toEqual([100_000, 80_000 - 150_000]);
    const depreciation = (s: { depreciation: Record<string, unknown>[] }) =>
      s.depreciation.map((r) => [r.name, r.rate, r.months, r.amount, r.closing]);
    expect(depreciation(first)).toEqual([
      ["PC", 0.25, 12, 120_000, 300_000],
      ["車", 0.167, 3, 50_100, 1_149_900],
    ]);
    // 償却費の合計は、損益計算書の減価償却費と同じ
    const second = await statements(Y2);
    expect(second.pnl.expenseDeductible).toBe(
      second.depreciation.reduce((s: number, r: { amount: number }) => s + r.amount, 0),
    );

    // 事業者情報が青色申告のときだけ。所得が上限で、赤字なら 0 円
    expect(first.pnl.blueReturnDeduction).toBeNull();
    await prisma.businessProfile.create({ data: { tenantId, blueReturn: true } });
    expect((await statements(Y1)).pnl.blueReturnDeduction).toBe(298_400);
    expect((await statements(Y2)).pnl.blueReturnDeduction).toBe(0);
    await prisma.businessProfile.deleteMany({ where: { tenantId } });
  });

  it("household の決算書は変わらず、個人事業主の形の貸借対照表を持たない", async () => {
    const home = await statements(Y1, "");
    expect(home.bs.sheet).toBeNull();
    expect(home.pnl.revenueTotal).toBe(200_000);
    // business はキャッシュしない（前の年の変更が、翌年の期首にも効くため）
    withCache.mockClear();
    await statements(Y1);
    expect(withCache).not.toHaveBeenCalled();
  });

  it("売掛金の金額を直したり消したりすると、決算書も変わる", async () => {
    await call(receivablePut, "PUT", { amount: 310_000 }, lateReceivableId);
    const edited = await statements(Y1);
    expect(edited.pnl.revenueTotal).toBe(510_000);
    expect(rows(edited.bs.sheet.left).売掛金).toEqual([0, 310_000]);
    expect(rows((await statements(Y2)).bs.sheet.left).売掛金).toEqual([310_000, 0]);

    await receivableDelete(makeReq("DELETE", "/api/x"), {
      params: Promise.resolve({ id: String(lateReceivableId) }),
    });
    const deleted = await statements(Y1);
    expect(deleted.pnl.revenueTotal).toBe(200_000);
    expect(deleted.bs.sheet.leftTotal).toEqual(deleted.bs.sheet.rightTotal);
    // 入金は売上の明細だけになり、入金した年の売上に戻る。もとの売掛金が無い入金の仕訳は帳簿に入れない
    const next = await statements(Y2);
    expect(next.pnl.revenueTotal).toBe(300_000);
    expect(next.bs.sheet.leftTotal).toEqual(next.bs.sheet.rightTotal);
  });
});
