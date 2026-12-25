import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/server/prisma";
import { withApi } from "@/lib/server/api-handler";
import { ROLES } from "@/lib/server/authz";
import { conflict } from "@/lib/server/api-error";
import { hashPassword } from "@/lib/server/auth";
import { seedDefaultAccountsForTenant } from "@/lib/accounting/default-accounts";
import { seedDefaultAllocationRulesForTenant } from "@/lib/budget/default-allocation-rules";

const CreateSchema = z.object({
  email: z.email(),
  name: z.string().min(1),
  role: z.enum(ROLES).default("viewer"),
  password: z.string().min(8),
  newTenant: z.boolean().optional(), // true で専用の空テナントを新規作成、既定は自テナントへ追加
});

// GET /api/admin/users … 自テナントのユーザー一覧（admin のみ）
export const GET = withApi({
  role: "admin",
  handler: async ({ user }) => {
    const users = await prisma.user.findMany({
      where: { tenantId: user.tenantId },
      orderBy: { id: "asc" },
      select: { id: true, email: true, name: true, role: true, mfaEnabled: true, createdAt: true },
    });
    return NextResponse.json({ data: users });
  },
});

// POST /api/admin/users … ユーザー新規作成（admin のみ）
export const POST = withApi({
  role: "admin",
  schema: CreateSchema,
  handler: async ({ user: actor, body, audit }) => {
    const { password, newTenant, ...fields } = body;
    const exists = await prisma.user.findUnique({ where: { email: fields.email } });
    if (exists) throw conflict("メールアドレスが既に使用されています");

    // hashPassword は CPU コストの高い非同期処理のため、DB トランザクションの外で先に計算する
    const passwordHash = await hashPassword(password);

    const user = await prisma.$transaction(async (tx) => {
      // 既定は自テナントへの追加（テナント間の分離を維持）。newTenant 指定時のみ空テナントを新設する。
      let tid = actor.tenantId;
      if (newTenant) {
        tid = (await tx.tenant.create({ data: { name: fields.name } })).id;
        // 新規テナントには家庭モードの既定勘定科目一式と予算配分ルールを自動登録する
        await seedDefaultAccountsForTenant(tx, tid);
        await seedDefaultAllocationRulesForTenant(tx, tid);
      }
      return tx.user.create({
        data: { ...fields, passwordHash, tenantId: tid },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          mfaEnabled: true,
          createdAt: true,
        },
      });
    });
    await audit("create", `user:${user.id}`);
    return NextResponse.json({ data: user }, { status: 201 });
  },
});
