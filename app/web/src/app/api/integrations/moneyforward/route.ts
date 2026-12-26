import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/server/api-handler";
import { authUrlResponse, exchangeCodeResponse } from "@/lib/server/accounting-oauth";
import { ApiError, badRequest } from "@/lib/server/api-error";

// マネーフォワード クラウド会計 API 設定（環境変数から取得）
// MF_CLIENT_ID, MF_CLIENT_SECRET, MF_REDIRECT_URI を .env で設定する
const PROVIDER = {
  name: "マネーフォワード",
  envPrefix: "MF",
  path: "/api/integrations/moneyforward",
  authUrl: "https://app.moneyforward.com/oauth/authorize",
  tokenUrl: "https://app.moneyforward.com/oauth/token",
  scope: "mf_account",
};
const MF_API_BASE = "https://invoice.moneyforward.com/api/v3";

// GET /api/integrations/moneyforward?action=auth_url
// OAuth 認可 URL を返す。
//
// GET /api/integrations/moneyforward?action=callback&code=XXX
// OAuth コールバック。認可コードをアクセストークンに交換して返す。
//
// GET /api/integrations/moneyforward?action=journals&accessToken=XXX
// マネーフォワード 仕訳帳データを取得して返す。
export const GET = withApi({
  role: "editor",
  querySchema: z.object({
    action: z.string().default("auth_url"),
    code: z.string().optional(),
    accessToken: z.string().optional(),
  }),
  handler: async ({ req, query }) => {
    const { action } = query;

    const { origin } = req.nextUrl;

    if (action === "auth_url") return authUrlResponse(PROVIDER, origin);
    if (action === "callback") return exchangeCodeResponse(PROVIDER, origin, query.code);

    if (action === "journals") {
      if (!query.accessToken) throw badRequest("accessToken が必要です");

      const journalsRes = await fetch(`${MF_API_BASE}/journals`, {
        headers: {
          Authorization: `Bearer ${query.accessToken}`,
          Accept: "application/json",
        },
      });
      if (!journalsRes.ok) {
        throw new ApiError(502, "マネーフォワード API 呼び出しに失敗しました");
      }
      const journalsData = (await journalsRes.json()) as { journals: unknown[] };

      return NextResponse.json({
        source: "moneyforward",
        count: journalsData.journals?.length ?? 0,
        journals: journalsData.journals,
        message: "仕訳データを取得しました。",
      });
    }

    throw badRequest(`unknown action: ${action}`);
  },
});
