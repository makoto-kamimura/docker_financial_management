import { describe, expect, it } from "vitest";
import type { AutoBook, BookAccount } from "./auto-journal";
import { bookFingerprint } from "./closed-books";

const account = (key: string, category: BookAccount["category"]): BookAccount => ({
  key,
  code: key,
  name: key,
  category,
  sub: null,
});
type Line = [string, "debit" | "credit", number];
const book = (
  journals: { date: string; description?: string; lines: Line[] }[],
  accounts = [account("bank", "ASSET"), account("sales", "REVENUE")],
) =>
  ({
    accounts: new Map(accounts.map((a) => [a.key, a])),
    journals: journals.map((j, i) => ({
      id: String(i),
      date: j.date,
      description: j.description ?? "",
      lines: j.lines.map(([key, side, amount]) => ({ key, side, amount })),
    })),
  }) as unknown as AutoBook;
const sale = (date: string, amount: number, description = "売上") => ({
  date,
  description,
  lines: [
    ["bank", "debit", amount],
    ["sales", "credit", amount],
  ] as Line[],
});

describe("bookFingerprint", () => {
  const base = bookFingerprint(book([sale("2025-03-10", 300)]));

  it("摘要・同じ月の中の日付・分け方が違っても、月と科目の額が同じなら変わらない", () => {
    expect(bookFingerprint(book([sale("2025-03-31", 300, "直した")]))).toBe(base);
    expect(bookFingerprint(book([sale("2025-03-10", 100), sale("2025-03-11", 200)]))).toBe(base);
  });

  it("額・月・科目の区分が変わると変わる", () => {
    expect(bookFingerprint(book([sale("2025-03-10", 301)]))).not.toBe(base);
    expect(bookFingerprint(book([sale("2025-04-10", 300)]))).not.toBe(base);
    expect(
      bookFingerprint(
        book([sale("2025-03-10", 300)], [account("bank", "ASSET"), account("sales", "LIABILITY")]),
      ),
    ).not.toBe(base);
  });

  it("打ち消し合って 0 円になる行は、無いのと同じ", () => {
    const cancelled = {
      date: "2025-05-01",
      lines: [
        ["bank", "debit", 50],
        ["bank", "credit", 50],
      ] as Line[],
    };
    expect(bookFingerprint(book([sale("2025-03-10", 300), cancelled]))).toBe(base);
  });
});
