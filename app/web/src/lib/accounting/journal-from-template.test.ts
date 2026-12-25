import { describe, expect, it } from "vitest";
import { descriptionFromTemplate, linesFromTemplate } from "./journal-from-template";

const template = {
  name: "家賃",
  description: "事務所の家賃",
  lines: [
    { side: "debit", account: { id: 10 }, amount: "80000", note: "4 階" },
    { side: "credit", account: { id: 20 }, amount: null, note: null },
  ],
};

describe("linesFromTemplate", () => {
  it("科目・金額・備考を写し、金額の無い行は空欄（0）にする", () => {
    expect(linesFromTemplate(template)).toEqual([
      { side: "debit", accountId: 10, amount: 80000, note: "4 階" },
      { side: "credit", accountId: 20, amount: 0, note: "" },
    ]);
  });

  it("借方・貸方の片方しか無ければ、もう片方の空の行を足す", () => {
    const lines = linesFromTemplate({ ...template, lines: [template.lines[0]] });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toEqual({ side: "credit", accountId: 0, amount: 0, note: "" });
  });
});

describe("descriptionFromTemplate", () => {
  it("入れてある摘要は残し、空なら説明、説明も無ければ名前を使う", () => {
    expect(descriptionFromTemplate("4 月分", template)).toBe("4 月分");
    expect(descriptionFromTemplate(" ", template)).toBe("事務所の家賃");
    expect(descriptionFromTemplate("", { ...template, description: null })).toBe("家賃");
  });
});
