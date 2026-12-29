import { describe, expect, it } from "vitest";
import { ensureOk, errorText } from "./ensure-ok";

const json = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe("ensureOk", () => {
  it("成功した応答はそのまま返す", async () => {
    const res = await ensureOk(json(200, { data: 1 }), "保存に失敗しました");
    expect(await res.json()).toEqual({ data: 1 });
  });

  it("失敗した応答は、サーバーの理由を message にして throw する", async () => {
    await expect(
      ensureOk(json(409, { error: "2025年の決算を確定しているため変更できません" }), "失敗"),
    ).rejects.toThrow("2025年の決算を確定しているため変更できません");
  });

  it("理由が文字列でない・JSON でないときは、用意した文言と HTTP の番号にする", async () => {
    await expect(
      ensureOk(json(400, { error: { fieldErrors: {} } }), "保存に失敗しました"),
    ).rejects.toThrow("保存に失敗しました。(HTTP 400)");
    await expect(
      ensureOk(Promise.resolve(new Response("<html>", { status: 502 })), "削除に失敗しました"),
    ).rejects.toThrow("削除に失敗しました。(HTTP 502)");
  });
});

describe("errorText", () => {
  it("Error でなければ用意した文言にする", () => {
    expect(errorText(new Error("理由"), "失敗")).toBe("理由");
    expect(errorText("x", "失敗")).toBe("失敗");
  });
});
