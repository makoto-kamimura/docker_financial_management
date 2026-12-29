/**
 * 決算書・総勘定元帳のキャッシュを消す操作と、インボイスの入金の結合テスト（実 DB 使用）
 *
 *   - 仕訳を自動で作る操作（インボイスの発行・売掛金と買掛金の登録と消込・減価償却・棚卸の確定）
 *   - 決算の確定の取り消し・会計年度の変更・事業者情報の変更
 *   - インボイスの一覧は売掛金を返し、その売掛金に入金を登録するとインボイスも入金済みになる
 *
 * 実行: `npm run test:integration`
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

const { invalidateCache } = vi.hoisted(() => ({ invalidateCache: vi.fn(async () => undefined) }));
vi.mock("@/lib/server/redis", () => ({
  withCache: async (_key: string, _ttl: number, fn: () => unknown) => fn(),
  invalidateCache,
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let actingUser: any = null;
vi.mock("@/lib/server/authz", async (original) => ({
  ...(await original<typeof import("@/lib/server/authz")>()),
  requireRole: vi.fn(async () => ({ user: actingUser })),
}));

import { prisma } from "@/lib/server/prisma";
import { emptyRouteContext } from "@/lib/server/api-handler";
import { DELETE as finalizeDelete } from "./finalize/route";
import { GET as invoicesGet, POST as invoicePost } from "../invoices/route";
import { PUT as invoicePut } from "../invoices/[id]/route";
import { POST as receivablePay } from "../receivables/[id]/pay/route";
import { POST as payablePost } from "../payables/route";
import { POST as payablePay } from "../payables/[id]/pay/route";
import { POST as depreciatePost } from "../fixed-assets/[id]/depreciate/route";
import { POST as inventoryClose } from "../inventories/[id]/close/route";
import { POST as fiscalYearPost } from "../fiscal-years/route";
import { PUT as profilePut } from "../business-profile/route";
import { POST as userPost } from "../admin/users/route";

const SUFFIX = `closing_cache_${Date.now()}`;
const YEAR = 2033;

function makeReq(method: string, url: string, body?: unknown) {
  return {
    method,
    nextUrl: new URL(url, "http://x"),
    json: () => Promise.resolve(body ?? {}),
    text: () => Promise.resolve(JSON.stringify(body ?? {})),
    headers: new Headers({ "Content-Type": "application/json" }),
  } as unknown as import("next/server").NextRequest;
}
const params = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });

let tenantId: number;

const expectCleared = (year: number) => {
  expect(invalidateCache).toHaveBeenCalledWith(`closing:statements:${tenantId}:${year}:*`);
  expect(invalidateCache).toHaveBeenCalledWith(`reports:ledger:${tenantId}:${year}:*`);
};

beforeAll(async () => {
  const tenant = await prisma.tenant.create({ data: { name: SUFFIX } });
  tenantId = tenant.id;
  const user = await prisma.user.create({
    data: {
      tenantId,
      email: `${SUFFIX}@example.com`,
      name: "決算テスト",
      passwordHash: "x",
      role: "admin",
    },
  });
  actingUser = { id: user.id, tenantId, role: "admin", email: user.email, name: user.name };
  await prisma.account.createMany({
    data: [
      { tenantId, code: "1100", name: "普通預金", category: "ASSET" },
      { tenantId, code: "1300", name: "売掛金", category: "ASSET" },
      { tenantId, code: "1400", name: "棚卸資産", category: "ASSET" },
      { tenantId, code: "3000", name: "買掛金", category: "LIABILITY" },
      { tenantId, code: "4000", name: "売上高", category: "REVENUE" },
      { tenantId, code: "5000", name: "仕入高", category: "COGS" },
      { tenantId, code: "7600", name: "減価償却費", category: "EXPENSE" },
    ],
  });
});

beforeEach(() => invalidateCache.mockClear());

afterAll(async () => {
  if (!tenantId) return;
  const where = { tenantId };
  await prisma.auditLog.deleteMany({ where: { tenantId } });
  await prisma.financialRecordHistory.deleteMany({ where: { record: where } });
  await prisma.financialRecord.deleteMany({ where });
  await prisma.journalDetail.deleteMany({ where: { journalEntry: where } });
  await prisma.journalEntry.deleteMany({ where });
  await prisma.receivable.deleteMany({ where });
  await prisma.payable.deleteMany({ where });
  await prisma.invoice.deleteMany({ where });
  await prisma.inventory.deleteMany({ where });
  await prisma.depreciation.deleteMany({ where: { fixedAsset: where } });
  await prisma.fixedAsset.deleteMany({ where });
  await prisma.businessProfile.deleteMany({ where });
  await prisma.fiscalYear.deleteMany({ where });
  await prisma.period.deleteMany({ where });
  await prisma.account.deleteMany({ where });
  await prisma.user.deleteMany({ where });
  await prisma.tenant.delete({ where: { id: tenantId } });
});

describe("インボイスの発行と入金", () => {
  it("一覧の売掛金に入金を登録すると、インボイスも入金済みになる", async () => {
    const created = await invoicePost(
      makeReq("POST", "/api/invoices", {
        customerName: "取引先",
        issueDate: `${YEAR}-04-01`,
        dueDate: `${YEAR}-04-30`,
        lines: [
          { description: "品A", quantity: 1, unitPrice: 104, taxRate: 0.1 },
          { description: "品B", quantity: 1, unitPrice: 105, taxRate: 0.08 },
        ],
      }),
      emptyRouteContext(),
    );
    expect(created.status).toBe(201);
    const invoice = (await created.json()).data;
    // 税率ごとに丸める（10.4 → 10、8.4 → 8）
    expect([Number(invoice.taxAmount), Number(invoice.total)]).toEqual([18, 227]);
    expect(invoice.receivable).toBeNull();

    const issued = await invoicePut(
      makeReq("PUT", `/api/invoices/${invoice.id}`, { status: "issued" }),
      params(invoice.id),
    );
    expect(issued.status).toBe(200);
    expectCleared(YEAR);

    const list = await invoicesGet(makeReq("GET", "/api/invoices"), emptyRouteContext());
    const listed = (await list.json()).data.find((i: { id: number }) => i.id === invoice.id);
    expect(Number(listed.receivable.amount)).toBe(227);

    invalidateCache.mockClear();
    const paid = await receivablePay(
      makeReq("POST", `/api/receivables/${listed.receivable.id}/pay`, {
        paidOn: `${YEAR + 1}-01-10`,
        paidAmount: 227,
      }),
      params(listed.receivable.id),
    );
    expect(paid.status).toBe(200);
    expectCleared(YEAR + 1); // 入金した日の年
    const after = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(after.status).toBe("paid");
  });
});

describe("決算のキャッシュを消す操作", () => {
  it("買掛金の登録と支払", async () => {
    const res = await payablePost(
      makeReq("POST", "/api/payables", {
        supplierName: "仕入先",
        description: "仕入",
        amount: 1000,
        issueDate: `${YEAR}-05-01`,
        dueDate: `${YEAR}-05-31`,
      }),
      emptyRouteContext(),
    );
    expect(res.status).toBe(201);
    expectCleared(YEAR);

    invalidateCache.mockClear();
    const { id } = (await res.json()).data;
    const pay = await payablePay(
      makeReq("POST", `/api/payables/${id}/pay`, { paidOn: `${YEAR}-05-31`, paidAmount: 1000 }),
      params(id),
    );
    expect(pay.status).toBe(200);
    expectCleared(YEAR);
  });

  it("減価償却と棚卸の確定", async () => {
    const asset = await prisma.fixedAsset.create({
      data: {
        tenantId,
        name: "パソコン",
        acquisitionCost: 100000,
        acquiredOn: new Date(`${YEAR}-01-10`),
        usefulLife: 4,
        method: "straight",
        bookValue: 100000,
      },
    });
    const depreciated = await depreciatePost(
      makeReq("POST", `/api/fixed-assets/${asset.id}/depreciate?year=${YEAR}`),
      params(asset.id),
    );
    expect(depreciated.status).toBe(201);
    expectCleared(YEAR);

    invalidateCache.mockClear();
    const inventory = await prisma.inventory.create({
      data: {
        tenantId,
        name: "期末",
        inventoryDate: new Date(`${YEAR}-12-31`),
        totalAmount: 5000,
      },
    });
    const closed = await inventoryClose(
      makeReq("POST", `/api/inventories/${inventory.id}/close`),
      params(inventory.id),
    );
    expect(closed.status).toBe(200);
    expectCleared(YEAR);
  });

  it("会計年度の登録と、決算の確定の取り消し", async () => {
    const res = await fiscalYearPost(
      makeReq("POST", "/api/fiscal-years", {
        year: YEAR,
        startDate: `${YEAR}-01-01`,
        endDate: `${YEAR}-12-31`,
      }),
      emptyRouteContext(),
    );
    expect(res.status).toBe(201);
    expectCleared(YEAR);

    invalidateCache.mockClear();
    const reopened = await finalizeDelete(
      makeReq("DELETE", `/api/closing/finalize?year=${YEAR}`),
      emptyRouteContext(),
    );
    expect(reopened.status).toBe(200);
    expectCleared(YEAR);
  });

  it("事業者情報の変更は、全年の決算書を消す", async () => {
    const res = await profilePut(
      makeReq("PUT", "/api/business-profile", { tradeName: "屋号" }),
      emptyRouteContext(),
    );
    expect(res.status).toBe(200);
    expect(invalidateCache).toHaveBeenCalledWith(`closing:statements:${tenantId}:*`);
  });
});

describe("ユーザーのロール", () => {
  it("accountant のユーザーを作れる", async () => {
    const res = await userPost(
      makeReq("POST", "/api/admin/users", {
        email: `acc_${SUFFIX}@example.com`,
        name: "会計担当",
        role: "accountant",
        password: "password-for-test",
      }),
      emptyRouteContext(),
    );
    expect(res.status).toBe(201);
    expect((await res.json()).data.role).toBe("accountant");
  });
});
