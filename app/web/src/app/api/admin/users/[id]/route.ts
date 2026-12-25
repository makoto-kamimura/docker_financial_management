import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/server/prisma";
import { withApi } from "@/lib/server/api-handler";
import { ROLES } from "@/lib/server/authz";
import { badRequest, notFound } from "@/lib/server/api-error";
import { hashPassword, invalidateAllSessions } from "@/lib/server/auth";

const UpdateSchema = z.object({
  name: z.string().min(1).optional(),
  role: z.enum(ROLES).optional(),
  password: z.string().min(8).optional(),
});

// PATCH /api/admin/users/[id] … 表示名・ロールの変更、パスワードリセット（admin のみ）
export const PATCH = withApi({
  role: "admin",
  schema: UpdateSchema,
  handler: async ({ user: actor, id, body, audit }) => {
    // 自テナントのユーザーのみ操作可能
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target || target.tenantId !== actor.tenantId) throw notFound();

    const { password, ...fields } = body;
    const data: Record<string, unknown> = { ...fields };
    if (password) data.passwordHash = await hashPassword(password);

    const user = await prisma.user.update({
      where: { id },
      data,
      select: { id: true, email: true, name: true, role: true, mfaEnabled: true, createdAt: true },
    });

    // パスワード・ロール変更時は既存セッションを全て失効させる（変更前の権限での操作を防ぐ）
    if (password || fields.role !== undefined) {
      await invalidateAllSessions(id);
      // S-12: 詳細設計書 §8 の記録必須イベント「session_revoked_all」
      await audit("session_revoked_all", `user:${id}`);
    }

    // 表示名を変えたときは、監査ログに変更前と変更後の名前を残す
    await audit(
      "update",
      `user:${id}`,
      fields.name !== undefined && fields.name !== target.name
        ? { before: { name: target.name }, after: { name: fields.name } }
        : undefined,
    );
    return NextResponse.json({ data: user });
  },
});

// DELETE /api/admin/users/[id] … ユーザー削除（admin のみ、自分自身は不可）
export const DELETE = withApi({
  role: "admin",
  handler: async ({ user: actor, id, audit }) => {
    if (id === actor.id) throw badRequest("自分自身は削除できません");

    // 自テナントのユーザーのみ操作可能
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target || target.tenantId !== actor.tenantId) throw notFound();

    await prisma.session.deleteMany({ where: { userId: id } });
    await prisma.user.delete({ where: { id } });
    await audit("delete", `user:${id}`);
    return new NextResponse(null, { status: 204 });
  },
});
