/**
 * 決算の確定のロックの結合テスト（実 DB 使用。README「14.2 決算確定」）。
 *
 * 1 年分を確定し、次を確かめる。
 *   - その年度と前の年度の明細・仕訳・台帳は変えられず、決算書の数字が動かない
 *   - 翌年の入金・償却や、決算書に効かない変更（名前・摘要）は行える
 *   - 取り込みは、確定した年度までの行だけを飛ばす
 *   - 取り消しは新しい年度から順に行い、取り消せばまた変えられる
 *
 * 実行: `npm run test:integration`
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/redis", () => ({
  withCache: vi.fn(async (_key: string, _ttl: number, fn: () => unknown) => fn()),
  invalidateCache: vi.fn().mockResolvedValue(undefined),
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let actingUser: any = null;
vi.mock("@/lib/server/authz", () => ({
  requireRole: vi.fn(async () => ({ user: actingUser })),
}));

import { prisma } from "@/lib/server/prisma";
import { emptyRouteContext } from "@/lib/server/api-handler";
import { createTestEntry } from "@/lib/ledger/test-entries";
import { PATCH as accountPatch } from "../accounts/[id]/route";
import { DELETE as actualDelete, POST as actualPost } from "../actuals/route";
import { DELETE as bankDelete, PATCH as bankPatch } from "../bank-accounts/[id]/route";
import { PATCH as bankCategorize } from "../bank-transactions/[id]/categorize/route";
import { GET as matrixGet } from "../financials/matrix/route";
import { DELETE as yearDelete, PUT as yearPut } from "../fiscal-years/[id]/route";
import { DELETE as assetDelete, PUT as assetPut } from "../fixed-assets/[id]/route";
import { POST as depreciatePost } from "../fixed-assets/[id]/depreciate/route";
import { POST as assetPost } from "../fixed-assets/route";
import { POST as importPost } from "../imports/route";
import { DELETE as inventoryDelete } from "../inventories/[id]/route";
import { POST as inventoryClose } from "../inventories/[id]/close/route";
import { POST as inventoryPost } from "../inventories/route";
import { POST as journalPost } from "../journals/route";
import { POST as autoProcessPost } from "../ledger/auto-process/route";
import { POST as loanPost } from "../loans/route";
import { DELETE as receivableDelete, PUT as receivablePut } from "../receivables/[id]/route";
import { POST as receivablePay } from "../receivables/[id]/pay/route";
import { POST as receivablePost } from "../receivables/route";
import { POST as tenantPost } from "../tenants/route";
import { DELETE as finalizeDelete, POST as finalizePost } from "./finalize/route";
import { GET as statementsGet } from "./statements/route";

const SUFFIX = `lock_${Date.now()}`;
const Y = 2024;

function makeReq(method: string, url: string, body?: unknown) {
  return {
    method,
    nextUrl: new URL(url, "http://localhost:3000"),
    json: () => Promise.resolve(body ?? {}),
    text: () => Promise.resolve(typeof body === "string" ? body : JSON.stringify(body ?? {})),
    headers: new Headers({ "Content-Type": "application/json" }),
  } as unknown as import("next/server").NextRequest;
}
type Handler = typeof tenantPost;
type Call = [handler: Handler, method: string, body?: unknown, id?: number, query?: string];
async function send(...[handler, method, body, id, query = ""]: Call) {
  const res = await handler(
    makeReq(method, `/api/x${query}`, body),
    id === undefined ? emptyRouteContext() : { params: Promise.resolve({ id: String(id) }) },
  );
  const json = res.status === 204 ? {} : await res.json();
  return { status: res.status, json };
}
/** 成功を確かめて data を返す */
async function call(...args: Call) {
  const { status, json } = await send(...args);
  expect(status, JSON.stringify(json)).toBeLessThan(300);
  return json.data;
}
/** 409 と理由を確かめる */
async function refused(...args: Call) {
  const { status, json } = await send(...args);
  expect(status, JSON.stringify(json)).toBe(409);
  expect(json.error).toContain(`${Y}年の決算`);
}
const statements = async (year: number) =>
  (await send(statementsGet, "GET", undefined, undefined, `?year=${year}&scope=business`)).json;
/** 決算書の数字（確定の状態と、科目・口座の名前は除く） */
const figures = async (year: number) => {
  const { pnl, bs, monthly, depreciation, trialBalance } = await statements(year);
  const amounts = JSON.stringify({ pnl, bs, monthly, depreciation, trialBalance }, (key, value) =>
    ["name", "soleName", "corporateName"].includes(key) ? undefined : value,
  );
  return JSON.parse(amounts);
};
const finalize = (year: number) =>
  send(finalizePost, "POST", { fiscalYear: year, netIncome: 0 }, undefined);
const reopen = (year: number) =>
  send(finalizeDelete, "DELETE", undefined, undefined, `?year=${year}`);

let bootTenantId: number;
let tenantId: number;
let bankId: number;
let homeBankId: number;
let salesId: number;
let closedEntryId: number;
let cashId: number;
let receivableId: number;
let assetId: number;
let notDepreciatedId: number;
let draftInventoryId: number;
let closedInventoryId: number;
let before: Awaited<ReturnType<typeof figures>>;

const cash = (date: string) => ({
  date,
  description: "メモ帳",
  accountCode: "H-3005",
  direction: "expense",
  amount: 500,
});
const receivable = (issueDate: string) => ({
  customerName: "C社",
  description: "制作",
  amount: 10_000,
  issueDate,
  dueDate: `${Y + 1}-02-28`,
});
const inventory = (inventoryDate: string) => ({
  name: `棚卸 ${inventoryDate}`,
  inventoryDate,
  items: [{ itemName: "商品", quantity: 1, unitPrice: 5_000 }],
});
const fixedAsset = (acquiredOn: string) => ({
  name: "PC",
  acquiredOn,
  acquisitionCost: 480_000,
  usefulLife: 4,
  method: "straight",
});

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
  const sales = await prisma.account.findUniqueOrThrow({
    where: { tenantId_code: { tenantId, code: "4000" } },
  });
  salesId = sales.id;
  const bank = { tenantId, bankName: "銀行", balanceAdjustment: 100_000 };
  bankId = (
    await prisma.bankAccount.create({ data: { ...bank, name: "事業口座", businessUse: true } })
  ).id;
  homeBankId = (await prisma.bankAccount.create({ data: { ...bank, name: "家計口座" } })).id;

  await createTestEntry(
    tenantId,
    { kind: "BANK", accountId: bankId },
    {
      date: new Date(`${Y}-03-10`),
      description: "A社",
      flow: 200_000,
      category: { id: sales.id, category: "REVENUE" },
      business: { businessUse: true, businessRatio: 100 },
    },
  );
  closedEntryId = (
    await createTestEntry(
      tenantId,
      { kind: "BANK", accountId: bankId },
      { date: new Date(`${Y}-05-10`), description: "まだ科目の無い入金", flow: 1_000 },
    )
  ).id;
  cashId = (await call(actualPost, "POST", cash(`${Y}-04-01`))).id;
  receivableId = (await call(receivablePost, "POST", receivable(`${Y}-11-30`))).id;
  assetId = (await call(assetPost, "POST", fixedAsset(`${Y}-07-01`))).id;
  await call(depreciatePost, "POST", undefined, assetId, `?year=${Y}`);
  notDepreciatedId = (await call(assetPost, "POST", fixedAsset(`${Y - 1}-04-01`))).id;
  closedInventoryId = (await call(inventoryPost, "POST", inventory(`${Y}-12-31`))).id;
  await call(inventoryClose, "POST", undefined, closedInventoryId);
  draftInventoryId = (await call(inventoryPost, "POST", inventory(`${Y}-12-30`))).id;

  expect((await finalize(Y)).status).toBe(200);
  before = await figures(Y);
});

afterAll(async () => {
  if (tenantId) {
    const where = { tenantId };
    await prisma.financialRecord.deleteMany({ where });
    await prisma.journalEntry.deleteMany({ where });
    await prisma.fixedAsset.deleteMany({ where });
    await prisma.receivable.deleteMany({ where });
    await prisma.inventory.deleteMany({ where });
    await prisma.loan.deleteMany({ where });
    await prisma.bankAccount.deleteMany({ where });
    await prisma.fiscalYear.deleteMany({ where });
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

describe("決算を確定した年度", () => {
  it("その年度と前の年度の明細・仕訳は、登録・変更・削除できない", async () => {
    await refused(actualPost, "POST", cash(`${Y}-06-01`));
    await refused(actualPost, "POST", cash(`${Y - 1}-06-01`)); // 期間がまだ無い前の年度
    await refused(actualDelete, "DELETE", undefined, undefined, `?id=${cashId}`);
    await refused(bankCategorize, "PATCH", { categoryAccountId: salesId }, closedEntryId);
    const detail = { accountId: salesId, amount: 100 };
    await refused(journalPost, "POST", {
      transactionDate: `${Y}-06-01`,
      description: "振替伝票",
      details: [
        { side: "debit", ...detail },
        { side: "credit", ...detail },
      ],
    });
  });

  it("その年度の売掛金・棚卸・固定資産・償却は、登録できない", async () => {
    await refused(receivablePost, "POST", receivable(`${Y}-12-01`));
    await refused(inventoryPost, "POST", inventory(`${Y}-12-31`));
    await refused(inventoryClose, "POST", undefined, draftInventoryId);
    await refused(inventoryDelete, "DELETE", undefined, closedInventoryId);
    await refused(assetPost, "POST", fixedAsset(`${Y}-10-01`));
    await refused(depreciatePost, "POST", undefined, notDepreciatedId, `?year=${Y}`);
  });

  it("決算書の数字が変わる台帳・口座・科目の変更は、できない", async () => {
    await refused(receivablePut, "PUT", { amount: 20_000 }, receivableId);
    await refused(receivableDelete, "DELETE", undefined, receivableId);
    await refused(assetPut, "PUT", { disposedOn: `${Y}-12-01` }, assetId);
    await refused(assetDelete, "DELETE", undefined, assetId);
    await refused(bankPatch, "PATCH", { balanceAdjustment: 150_000 }, bankId);
    await refused(bankPatch, "PATCH", { businessUse: false }, bankId);
    await refused(bankPatch, "PATCH", { businessUse: true }, homeBankId);
    await refused(loanPost, "POST", {
      lenderName: "公庫",
      amount: 500_000,
      borrowedOn: `${Y}-06-01`,
      repaymentDate: `${Y + 5}-06-01`,
      businessUse: true,
    });
    await refused(accountPatch, "PATCH", { category: "LIABILITY" }, salesId);
    // 断った変更は残らない
    expect(await prisma.loan.count({ where: { tenantId } })).toBe(0);
    expect(
      (
        await prisma.receivable.findUniqueOrThrow({ where: { id: receivableId } })
      ).amount.toNumber(),
    ).toBe(10_000);
    expect(await figures(Y)).toEqual(before);
  });

  it("明細が無くても、残高の差額を持つ事業用の口座は削除できない", async () => {
    const { id } = await prisma.bankAccount.create({
      data: {
        tenantId,
        name: "差額だけの口座",
        bankName: "銀行",
        businessUse: true,
        balanceAdjustment: 0,
      },
    });
    await prisma.bankAccount.update({ where: { id }, data: { balanceAdjustment: 7_000 } });
    await refused(bankDelete, "DELETE", undefined, id);
    await prisma.bankAccount.delete({ where: { id } });
  });

  it("翌年の入金・償却・明細と、決算書に効かない変更は行える", async () => {
    await call(receivablePut, "PUT", { description: "制作費（摘要を直した）" }, receivableId);
    await call(
      receivablePay,
      "POST",
      { paidOn: `${Y + 1}-01-31`, paidAmount: 10_000 },
      receivableId,
    );
    await call(depreciatePost, "POST", undefined, assetId, `?year=${Y + 1}`);
    await call(actualPost, "POST", cash(`${Y + 1}-01-05`));
    await call(bankPatch, "PATCH", { name: "事業口座（改名）" }, bankId);
    await call(bankPatch, "PATCH", { balanceAdjustment: 1 }, homeBankId);
    await call(accountPatch, "PATCH", { corporateName: "売上" }, salesId);
    const { bs, ...rest } = await figures(Y);
    const { notices, ...sheet } = bs;
    expect({ ...rest, bs: { ...sheet, notices: before.bs.notices } }).toEqual(before);
    expect(notices).toEqual(expect.any(Array)); // 入金したので、確かめてほしいことは変わってよい
  });

  it("取り込みとまとめて自動処理は、確定した年度までの明細を飛ばして数える", async () => {
    const csv = [
      "date,description,amount",
      `${Y - 1}-05-10,前の年度,-100`,
      `${Y}-06-10,確定した年度,-200`,
      `${Y + 1}-06-10,翌年,-300`,
    ].join("\n");
    const { status, json } = await send(
      importPost,
      "POST",
      csv,
      undefined,
      `?target=bank&accountId=${homeBankId}`,
    );
    expect(status).toBe(201);
    expect(json.result).toMatchObject({ inserted: 1, skipped: 0, locked: 2 });

    const auto = await send(autoProcessPost, "POST", undefined, undefined, "?reset=1");
    expect(auto.status).toBe(200);
    const after = await figures(Y);
    expect(after.pnl).toEqual(before.pnl);
    expect(after.bs.sheet).toEqual(before.bs.sheet);
    expect(after.monthly).toEqual(before.monthly);
  });

  it("実績の一覧に、年度ごと変えられないことを返す", async () => {
    const matrix = async (year: number) =>
      (await send(matrixGet, "GET", undefined, undefined, `?year=${year}`)).json.yearClosed;
    expect([await matrix(Y - 1), await matrix(Y), await matrix(Y + 1)]).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe("確定と取り消し", () => {
  it("まだ始まっていない年度は確定できない", async () => {
    expect((await finalize(new Date().getFullYear() + 1)).status).toBe(400);
  });

  it("取り消しは新しい年度から順に行う。会計年度管理の画面からも同じ", async () => {
    expect((await finalize(Y + 1)).status).toBe(200);
    const year = await prisma.fiscalYear.findUniqueOrThrow({
      where: { tenantId_year: { tenantId, year: Y } },
    });
    const refusedReopen = await reopen(Y);
    expect(refusedReopen.status).toBe(409);
    expect(refusedReopen.json.error).toContain(`先に${Y + 1}年の確定を取り消して`);
    expect((await send(yearPut, "PUT", { status: "open" }, year.id)).status).toBe(409);
    expect((await send(yearDelete, "DELETE", undefined, year.id)).status).toBe(409);

    expect((await reopen(Y + 1)).status).toBe(200);
    expect((await reopen(Y)).status).toBe(200);
    await call(actualPost, "POST", cash(`${Y}-06-01`));
    await call(bankPatch, "PATCH", { balanceAdjustment: 150_000 }, bankId);
    expect((await figures(Y)).bs).not.toEqual(before.bs);

    const logs = await prisma.auditLog.findMany({
      where: { userId: actingUser.id, action: { in: ["close_fiscal_year", "reopen_fiscal_year"] } },
      orderBy: { id: "asc" },
      select: { action: true },
    });
    expect(logs.map((l) => l.action)).toEqual([
      "close_fiscal_year",
      "close_fiscal_year",
      "reopen_fiscal_year",
      "reopen_fiscal_year",
    ]);
  });
});
