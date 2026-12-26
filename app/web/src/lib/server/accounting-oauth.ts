import { NextResponse } from "next/server";
import { ApiError, badRequest } from "@/lib/server/api-error";

// freee・マネーフォワードとの連携で共通の、OAuth 2.0 の認可コードの流れ。
// 接続の設定は <envPrefix>_CLIENT_ID・_CLIENT_SECRET・_REDIRECT_URI（.env）。

type Provider = {
  /** 画面に出す名前 */
  name: string;
  /** 環境変数の接頭辞 */
  envPrefix: string;
  /** この API の場所（戻り先の URL の既定に使う） */
  path: string;
  authUrl: string;
  tokenUrl: string;
  scope: string;
};

const redirectUriOf = (p: Provider, origin: string) =>
  process.env[`${p.envPrefix}_REDIRECT_URI`] ?? `${origin}${p.path}?action=callback`;

/** 認可の画面の URL を返す。画面がこの URL に移して認可を始める */
export function authUrlResponse(p: Provider, origin: string) {
  const clientId = process.env[`${p.envPrefix}_CLIENT_ID`];
  if (!clientId) {
    return NextResponse.json(
      {
        error: `${p.envPrefix}_CLIENT_ID が設定されていません。環境変数を設定してください。`,
        configured: false,
      },
      { status: 503 },
    );
  }
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUriOf(p, origin),
    scope: p.scope,
  });
  return NextResponse.json({ authUrl: `${p.authUrl}?${params}`, configured: true });
}

/** 認可コードをアクセストークンに換えて返す */
export async function exchangeCodeResponse(p: Provider, origin: string, code: string | undefined) {
  const clientId = process.env[`${p.envPrefix}_CLIENT_ID`];
  const clientSecret = process.env[`${p.envPrefix}_CLIENT_SECRET`];
  if (!code || !clientId || !clientSecret) {
    throw badRequest("認可コードまたは設定が不足しています");
  }

  const res = await fetch(p.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUriOf(p, origin),
    }),
  });
  if (!res.ok) throw new ApiError(502, "トークン取得に失敗しました");

  const token = (await res.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
  };
  // TODO: DB にトークンを暗号化して保存する
  return NextResponse.json({
    message: `${p.name} 連携が完了しました。`,
    accessToken: token.access_token,
    expiresIn: token.expires_in,
  });
}
