import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { badRequest } from "@/lib/server/api-error";
import { invalidateClosingCaches } from "@/lib/server/closing-cache";
import { assertReopenable } from "@/lib/accounting/closing-lock";

const FinalizeSchema = z.object({
  fiscalYear: z.number().int(),
  netIncome: z.number(),
});

// D-2: 会計年度の締め状態は FiscalYear（旧 FiscalYearClose を統合）で一元管理する。
// fiscalYear は Period.fiscalYear と同じ「暦年」整数。/fiscal-years で事前登録されていない
// 年度を確定した場合は、暦年（1/1〜12/31）で FiscalYear 行を自動作成する。
function calendarYearRange(year: number) {
  return { startDate: new Date(Date.UTC(year, 0, 1)), endDate: new Date(Date.UTC(year, 11, 31)) };
}

// POST /api/closing/finalize … 決算確定（キャッシュ無効化、editor 以上）
//   確定すると、その年度までの明細・仕訳・台帳は変えられなくなる（lib/accounting/closing-lock.ts）。
//   先の年度を確定すると今の記録まで止まるので、まだ始まっていない年度は確定できない
export const POST = withApi({
  role: "editor",
  schema: FinalizeSchema,
  handler: async ({ user, db, body, audit }) => {
    const { tenantId } = user;
    if (body.fiscalYear > new Date().getFullYear()) {
      throw badRequest(`${body.fiscalYear}年度はまだ始まっていないため、決算を確定できません`);
    }

    const existing = await db.fiscalYear.findUnique({
      where: { tenantId_year: { tenantId, year: body.fiscalYear } },
    });
    if (existing?.status === "closed") {
      throw badRequest(`${body.fiscalYear}年度は既に決算確定済みです`);
    }

    const close = existing
      ? await db.fiscalYear.update({
          where: { id: existing.id },
          data: { status: "closed", closedAt: new Date(), netIncome: body.netIncome },
        })
      : await db.fiscalYear.create({
          data: {
            tenantId,
            year: body.fiscalYear,
            ...calendarYearRange(body.fiscalYear),
            status: "closed",
            closedAt: new Date(),
            netIncome: body.netIncome,
          },
        });

    await invalidateClosingCaches(tenantId, body.fiscalYear);
    await audit("close_fiscal_year", `fiscal_year:${body.fiscalYear}`, {
      after: { netIncome: body.netIncome },
    });

    return NextResponse.json({ data: close });
  },
});

// DELETE /api/closing/finalize?year= … 決算確定の取り消し（editor 以上）。後の年度を確定していれば 409
export const DELETE = withApi({
  role: "editor",
  querySchema: z.object({ year: z.coerce.number().int() }),
  handler: async ({ user, db, query, audit }) => {
    const { tenantId } = user;
    await assertReopenable(db, query.year);
    const existing = await db.fiscalYear.findUnique({
      where: { tenantId_year: { tenantId, year: query.year } },
    });
    const close = existing
      ? await db.fiscalYear.update({
          where: { id: existing.id },
          data: { status: "open", closedAt: null },
        })
      : await db.fiscalYear.create({
          data: { tenantId, year: query.year, ...calendarYearRange(query.year), status: "open" },
        });

    await invalidateClosingCaches(tenantId, query.year);
    if (existing?.status === "closed") {
      await audit("reopen_fiscal_year", `fiscal_year:${query.year}`, {
        before: { closedAt: existing.closedAt?.toISOString() ?? null },
      });
    }

    return NextResponse.json({ data: close });
  },
});
