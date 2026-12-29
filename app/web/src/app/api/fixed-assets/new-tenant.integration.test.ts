/**
 * 作ったばかりのテナント（既定の科目のまま）で、減価償却・売掛金の入金・棚卸の記帳ができることの結合テスト（実 DB 使用）。
 * 科目をテストの中で作ると、既定の科目に抜けがあっても気づけないので、テナントは POST /api/tenants で作る。
 *
 * 実行: `npm run test:integration`
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/redis", () => ({
  withCache: vi
    .fn()
    .mockImplementation(async (_key: string, _ttl: number, fn: () => unknown) => fn()),
  invalidateCache: vi.fn().mockResolvedValue(undefined),
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let actingUser: any = null;
vi.mock("@/lib/server/authz", () => ({
  requireRole: vi.fn(async () => {
    if (!actingUser) return { error: new Response("unauthorized", { status: 401 }) };
    return { user: actingUser };
  }),
}));

import { prisma } from "@/lib/server/prisma";
import { tenantDb } from "@/lib/server/tenant-db";
import { emptyRouteContext } from "@/lib/server/api-handler";
import { BUSINESS_ACCOUNT_CODES } from "@/lib/accounting/business-accounts";
import { loadAllocationRulesView } from "@/lib/budget/allocation-data";
import { POST as tenantPost } from "../tenants/route";
import { POST as accountPost } from "../accounts/route";
import { GET as statementsGet } from "../closing/statements/route";
import { GET as autoJournalsGet } from "../journals/auto/route";
import { POST as inventoryPost } from "../inventories/route";
import { POST as inventoryClose } from "../inventories/[id]/close/route";
import { POST as receivablePost } from "../receivables/route";
import { POST as receivablePay } from "../receivables/[id]/pay/route";
import { GET as assetsGet, POST as assetPost } from "./route";
import { POST as depreciatePost } from "./[id]/depreciate/route";

const SUFFIX = `newtenant_${Date.now()}`;
const YEAR = 2031;

function makeReq(method: string, url: string, body?: unknown) {
  return {
    method,
    nextUrl: new URL(url, "http://localhost:3000"),
    json: () => Promise.resolve(body ?? {}),
    text: () => Promise.resolve(JSON.stringify(body ?? {})),
    headers: new Headers({ "Content-Type": "application/json" }),
  } as unknown as import("next/server").NextRequest;
}
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

let bootTenantId: number;
let tenantId: number;

const addAsset = async (o: object = {}) => {
  const res = await assetPost(
    makeReq("POST", "/api/fixed-assets", {
      name: "業務用PC",
      acquiredOn: `${YEAR}-07-01`,
      acquisitionCost: 480_000,
      usefulLife: 4,
      method: "straight",
      ...o,
    }),
    emptyRouteContext(),
  );
  return { status: res.status, json: await res.json() };
};
const depreciate = async (id: number, year: number) => {
  const res = await depreciatePost(
    makeReq("POST", `/api/fixed-assets/${id}/depreciate?year=${year}`),
    params(id),
  );
  return { status: res.status, json: await res.json() };
};
const statements = async (year: number) =>
  (
    await statementsGet(
      makeReq("GET", `/api/closing/statements?year=${year}&scope=business`),
      emptyRouteContext(),
    )
  ).json();
const book = async (year: number) =>
  (
    await autoJournalsGet(makeReq("GET", `/api/journals/auto?year=${year}`), emptyRouteContext())
  ).json();

beforeAll(async () => {
  bootTenantId = (await prisma.tenant.create({ data: { name: `Boot_${SUFFIX}` } })).id;
  const user = await prisma.user.create({
    data: {
      tenantId: bootTenantId,
      email: `${SUFFIX}@example.com`,
      name: "新規",
      passwordHash: "x",
      role: "admin",
    },
  });
  actingUser = {
    id: user.id,
    tenantId: bootTenantId,
    role: "admin",
    email: user.email,
    name: user.name,
  };
  const res = await tenantPost(
    makeReq("POST", "/api/tenants", { name: `New_${SUFFIX}` }),
    emptyRouteContext(),
  );
  expect(res.status).toBe(201);
  tenantId = (await res.json()).data.id;
  actingUser = { ...actingUser, tenantId };
});

afterAll(async () => {
  if (tenantId) {
    const where = { tenantId };
    await prisma.financialRecord.deleteMany({ where });
    await prisma.journalEntry.deleteMany({ where });
    await prisma.fixedAsset.deleteMany({ where });
    await prisma.receivable.deleteMany({ where });
    await prisma.inventory.deleteMany({ where });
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

describe("作ったばかりのテナント", () => {
  it("事業用の科目が登録されていて、資産の科目の自動採番は H- のまま", async () => {
    const codes = (await prisma.account.findMany({ where: { tenantId } })).map((a) => a.code);
    expect(codes).toEqual(expect.arrayContaining(BUSINESS_ACCOUNT_CODES));

    const res = await accountPost(
      makeReq("POST", "/api/accounts", { name: "保証金", category: "ASSET" }),
      emptyRouteContext(),
    );
    expect((await res.json()).data.code).toBe("H-5005");
  });

  it("実績の無い仕入高・減価償却費は、家庭の予算配分に入らず、事業の配分には入る", async () => {
    const db = tenantDb(tenantId);
    const codesOf = async (scope: "HOUSEHOLD" | "BUSINESS") => {
      const view = await loadAllocationRulesView(db, tenantId, scope);
      return [...view.rules.flatMap((r) => r.accounts), ...view.unassigned].map((a) => a.code);
    };
    const household = await codesOf("HOUSEHOLD");
    expect(household).toContain("H-3001");
    expect(household).not.toContain("5000");
    expect(household).not.toContain("7600");
    expect(await codesOf("BUSINESS")).toEqual(expect.arrayContaining(["5000", "7600"]));
  });

  it("償却が、月割りの額で決算書の経費と帳簿に入る", async () => {
    const asset = await addAsset();
    expect(asset.status).toBe(201);
    const id = asset.json.data.id;

    const res = await depreciate(id, YEAR);
    expect(res.status).toBe(201);
    expect(Number(res.json.data.amount)).toBe(60_000);

    const s = await statements(YEAR);
    expect(s.pnl.expenses).toMatchObject([{ code: "7600", deductible: 60_000 }]);
    expect(s.pnl.netIncome).toBe(-60_000);
    const b = await book(YEAR);
    expect(b.skippedJournals).toEqual([]);
    expect(
      b.data.map((j: { lines: { account: { name: string }; side: string; amount: number }[] }) =>
        j.lines.map((l) => [l.account.name, l.side, l.amount]),
      ),
    ).toEqual([
      // 取得（お金の出どころは分からないので事業主借）と、償却
      [
        ["有形固定資産", "debit", 480_000],
        ["事業主借", "credit", 480_000],
      ],
      [
        ["減価償却累計額", "credit", 60_000],
        ["減価償却費", "debit", 60_000],
      ],
    ]);

    // 同じ年は二重に計上できない。取得より前の年は計上できない
    expect((await depreciate(id, YEAR)).status).toBe(400);
    const early = await depreciate(id, YEAR - 1);
    expect(early.status).toBe(400);
    expect(early.json.error).toContain("取得する前");
  });

  it("計上する順番が前後しても、額と帳簿価額は変わらない", async () => {
    const { json } = await addAsset({
      name: "車",
      method: "declining",
      acquisitionCost: 1_000_000,
    });
    const id = json.data.id;
    // 定率法 4 年（0.500）: 1 年目 250,000（6 か月）、2 年目 750,000 × 0.5 = 375,000
    expect(Number((await depreciate(id, YEAR + 1)).json.data.amount)).toBe(375_000);
    expect(Number((await depreciate(id, YEAR)).json.data.amount)).toBe(250_000);
    const list = await (
      await assetsGet(makeReq("GET", "/api/fixed-assets"), emptyRouteContext())
    ).json();
    const car = list.data.find((a: { id: number }) => a.id === id);
    expect(Number(car.bookValue)).toBe(375_000);
  });

  it("計算できない資産は、登録の時点で断る", async () => {
    const old = await addAsset({ acquiredOn: "2007-03-31" });
    expect(old.status).toBe(400);
    expect(old.json.error).toContain("2007年4月1日");
  });

  it("減価償却費の科目が無ければ、償却を記録せずに断る", async () => {
    const { json } = await addAsset({ name: "棚" });
    const where = { tenantId_code: { tenantId, code: "7600" } };
    await prisma.account.update({ where, data: { code: "7600x" } });
    try {
      const res = await depreciate(json.data.id, YEAR);
      expect(res.status).toBe(400);
      expect(res.json.error).toContain("7600");
      expect(await prisma.depreciation.count({ where: { fixedAssetId: json.data.id } })).toBe(0);
    } finally {
      await prisma.account.update({
        where: { tenantId_code: { tenantId, code: "7600x" } },
        data: { code: "7600" },
      });
    }
  });

  it("売掛金の入金を登録でき、請求した年の売上と、入金した年の戻しが帳簿に入る", async () => {
    const created = await receivablePost(
      makeReq("POST", "/api/receivables", {
        customerName: "得意先",
        description: "開発",
        amount: 550_000,
        issueDate: `${YEAR + 2}-12-20`,
        dueDate: `${YEAR + 3}-01-31`,
      }),
      emptyRouteContext(),
    );
    expect(created.status).toBe(201);
    const { id } = (await created.json()).data;
    const paid = await receivablePay(
      makeReq("POST", `/api/receivables/${id}/pay`, {
        paidOn: `${YEAR + 3}-01-31`,
        paidAmount: 550_000,
      }),
      params(id),
    );
    expect(paid.status).toBe(200);

    const linesOf = async (year: number) => {
      const b = await book(year);
      // 登録のときに記録した仕訳は、台帳から作る仕訳と重なるので使わない
      expect(b.skippedJournals).toEqual([]);
      return b.data
        .filter((j: { source: string }) => j.source === "bill")
        .map((j: { date: string; lines: { account: { name: string }; side: string }[] }) => [
          j.date,
          ...j.lines.map((l) => `${l.account.name} ${l.side}`),
        ]);
    };
    expect(await linesOf(YEAR + 2)).toEqual([
      [`${YEAR + 2}-12-20`, "売掛金 debit", "売上高 credit"],
    ]);
    expect(await linesOf(YEAR + 3)).toEqual([
      [`${YEAR + 3}-01-31`, "売上高 debit", "売掛金 credit"],
    ]);
  });

  it("棚卸を確定すると、棚卸資産の実績ができる", async () => {
    const created = await inventoryPost(
      makeReq("POST", "/api/inventories", {
        name: "期末",
        inventoryDate: `${YEAR + 2}-12-31`,
        items: [{ itemName: "商品", quantity: 10, unitPrice: 20_000 }],
      }),
      emptyRouteContext(),
    );
    const { id } = (await created.json()).data;
    const closed = await inventoryClose(
      makeReq("POST", `/api/inventories/${id}/close`),
      params(id),
    );
    expect(closed.status).toBe(200);
    const stock = await prisma.financialRecord.findMany({
      where: { tenantId, account: { code: "1400" } },
    });
    expect(stock.map((r) => Number(r.amount))).toEqual([200_000]);
  });
});
