import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { zDate } from "@/lib/common/zod-helpers";
import { badRequest } from "@/lib/server/api-error";
import { DEPRECIATION_METHODS, depreciationUnsupportedReason } from "@/lib/accounting/depreciation";
import { assertYearOpen } from "@/lib/accounting/closing-lock";

const FixedAssetSchema = z.object({
  name: z.string().min(1),
  category: z.string().default("tangible"),
  acquiredOn: zDate,
  acquisitionCost: z.number().positive(),
  usefulLife: z.number().int().positive(),
  method: z.enum(DEPRECIATION_METHODS).default("straight"),
});

// GET /api/fixed-assets … 固定資産一覧（償却履歴付き）
export const GET = withApi({
  role: "viewer",
  handler: async ({ user, db }) => {
    const assets = await db.fixedAsset.findMany({
      where: { tenantId: user.tenantId },
      include: { depreciations: { orderBy: { fiscalYear: "asc" } } },
      orderBy: { acquiredOn: "desc" },
    });
    return NextResponse.json({ data: assets });
  },
});

// POST /api/fixed-assets … 固定資産の登録（editor 以上）。償却を計算できない資産は登録の時点で断る
export const POST = withApi({
  role: "editor",
  schema: FixedAssetSchema,
  handler: async ({ user, db, body }) => {
    const reason = depreciationUnsupportedReason(body);
    if (reason) throw badRequest(reason);
    await assertYearOpen(db, body.acquiredOn.getFullYear());

    const asset = await db.fixedAsset.create({
      data: {
        tenantId: user.tenantId,
        name: body.name,
        category: body.category,
        acquiredOn: body.acquiredOn,
        acquisitionCost: body.acquisitionCost,
        usefulLife: body.usefulLife,
        method: body.method,
        bookValue: body.acquisitionCost,
      },
    });
    return NextResponse.json({ data: asset }, { status: 201 });
  },
});
