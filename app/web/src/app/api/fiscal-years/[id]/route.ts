import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { conflict, notFound } from "@/lib/server/api-error";
import { zDate } from "@/lib/common/zod-helpers";
import { invalidateClosingCaches } from "@/lib/server/closing-cache";
import { assertReopenable } from "@/lib/accounting/closing-lock";

const UpdateSchema = z.object({
  status: z.string().optional(),
  endDate: zDate.optional(),
});

// PUT /api/fiscal-years/[id] … 会計年度の更新（editor 以上）
export const PUT = withApi({
  role: "editor",
  schema: UpdateSchema,
  handler: async ({ user, db, id, body }) => {
    const existing = await db.fiscalYear.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!existing) throw notFound();

    // D-2: status は決算確定（/closing/finalize）と同じ FiscalYear 行を共有するため、
    // ここでの手動トグルも closedAt を連動させて整合を保つ
    const reopening = existing.status === "closed" && !!body.status && body.status !== "closed";
    if (reopening) await assertReopenable(db, existing.year);
    const fy = await db.fiscalYear.update({
      where: { id },
      data: {
        ...(body.status && {
          status: body.status,
          closedAt: body.status === "closed" ? new Date() : null,
        }),
        ...(body.endDate && { endDate: body.endDate }),
      },
    });
    await invalidateClosingCaches(user.tenantId, fy.year);
    return NextResponse.json({ data: fy });
  },
});

// DELETE /api/fiscal-years/[id] … 会計年度の削除（admin）。決算を確定した年度は、確定を取り消すまで消せない
export const DELETE = withApi({
  role: "admin",
  handler: async ({ user, db, id }) => {
    const existing = await db.fiscalYear.findUnique({ where: { id, tenantId: user.tenantId } });
    if (!existing) throw notFound();

    if (existing.status === "closed") {
      throw conflict(
        `${existing.year}年の決算を確定しているため削除できません。先に確定を取り消してください`,
      );
    }
    await db.fiscalYear.delete({ where: { id } });
    await invalidateClosingCaches(user.tenantId, existing.year);
    return NextResponse.json({ ok: true });
  },
});
