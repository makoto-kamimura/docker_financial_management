import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { authUrlResponse, exchangeCodeResponse } from "@/lib/server/accounting-oauth";
import { ApiError, badRequest } from "@/lib/server/api-error";

// freee API OAuth 2.0 設定（環境変数から取得）
// FREEE_CLIENT_ID, FREEE_CLIENT_SECRET, FREEE_REDIRECT_URI を .env で設定する
const PROVIDER = {
  name: "freee",
  envPrefix: "FREEE",
  path: "/api/integrations/freee",
  authUrl: "https://accounts.secure.freee.co.jp/public_api/authorize",
  tokenUrl: "https://accounts.secure.freee.co.jp/public_api/token",
  scope: "read write",
};
const FREEE_API_BASE = "https://api.freee.co.jp";

// GET /api/integrations/freee?action=auth_url
// OAuth 認可 URL を返す。フロントがこの URL にリダイレクトして認可フローを開始する。
//
// GET /api/integrations/freee?action=callback&code=XXX
// OAuth コールバック。認可コードをアクセストークンに交換して返す。
// 本番運用では access_token / refresh_token を DB (encrypted) に保存する。
//
// GET /api/integrations/freee?action=deals&accessToken=XXX&companyId=XXX
// freee 取引一覧（deals）を取得して財務記録形式に変換して返す。
export const GET = withApi({
  role: "editor",
  querySchema: z.object({
    action: z.string().default("auth_url"),
    code: z.string().optional(),
    accessToken: z.string().optional(),
    companyId: z.string().optional(),
  }),
  handler: async ({ req, query }) => {
    const { action } = query;

    const { origin } = req.nextUrl;

    if (action === "auth_url") return authUrlResponse(PROVIDER, origin);
    if (action === "callback") return exchangeCodeResponse(PROVIDER, origin, query.code);

    if (action === "deals") {
      const { accessToken, companyId } = query;
      if (!accessToken || !companyId) throw badRequest("accessToken と companyId が必要です");

      const dealsRes = await fetch(
        `${FREEE_API_BASE}/api/1/deals?company_id=${companyId}&limit=100`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!dealsRes.ok) throw new ApiError(502, "freee API 呼び出しに失敗しました");

      const dealsData = (await dealsRes.json()) as { deals: unknown[] };

      // freee 取引 → 財務記録形式に変換（実際の変換ロジックはフィールドマッピングが必要）
      return NextResponse.json({
        source: "freee",
        count: dealsData.deals.length,
        deals: dealsData.deals,
        message:
          "取引データを取得しました。インポートするには POST /api/financials/import を使用してください。",
      });
    }

    throw badRequest(`unknown action: ${action}`);
  },
});
