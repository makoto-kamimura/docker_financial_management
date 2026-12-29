/**
 * 事業者情報の保存の結合テスト（実 DB 使用）。
 *
 * 課税方式は画面に出していない（README「14.5 消費税」）ので、画面からの保存では送られてこない。
 * 保存済みの値が既定値（免税）に戻らないことを確かめる。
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
import { PUT } from "./route";

let tenantId: number;

const put = async (body: unknown) => {
  const req = {
    method: "PUT",
    nextUrl: new URL("http://localhost:3000/api/business-profile"),
    json: () => Promise.resolve(body),
    headers: new Headers({ "Content-Type": "application/json" }),
  } as unknown as import("next/server").NextRequest;
  const res = await PUT(req, emptyRouteContext());
  expect(res.status).toBe(200);
  return (await res.json()).data;
};

beforeAll(async () => {
  tenantId = (await prisma.tenant.create({ data: { name: `Profile_${Date.now()}` } })).id;
  actingUser = { id: 0, tenantId, role: "editor", email: "", name: "" };
});

afterAll(async () => {
  await prisma.businessProfile.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
  await prisma.$disconnect();
});

describe("PUT /api/business-profile", () => {
  it("課税方式を省略すると、はじめは免税になり、保存済みの値は変えない", async () => {
    expect(await put({ tradeName: "屋号", blueReturn: true })).toMatchObject({
      tradeName: "屋号",
      taxationType: "exempt",
    });
    expect(await put({ taxationType: "general" })).toMatchObject({ taxationType: "general" });
    expect(await put({ tradeName: "新しい屋号", blueReturn: true })).toMatchObject({
      tradeName: "新しい屋号",
      blueReturn: true,
      taxationType: "general",
    });
  });
});
