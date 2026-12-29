// API の失敗を Error にする（クライアント専用）。
//
// 確定した決算や実績のロックなど、サーバーは断った理由を { error } で返す。fetch は 4xx でも成功扱いなので、
// そのまま画面を読み直すと「押したのに何も起きない」ように見える。useMutation の error や catch で理由を出す。

/** 応答が失敗なら、サーバーの理由（無ければ fallback と HTTP の番号）を message にした Error を throw する */
export async function ensureOk(request: Promise<Response>, fallback: string): Promise<Response> {
  const res = await request;
  if (res.ok) return res;
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  throw new Error(
    typeof body?.error === "string" ? body.error : `${fallback}。(HTTP ${res.status})`,
  );
}

/** catch した値を画面に出す文言にする */
export const errorText = (e: unknown, fallback: string) =>
  e instanceof Error && e.message ? e.message : fallback;
