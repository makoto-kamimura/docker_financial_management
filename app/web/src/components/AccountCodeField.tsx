"use client";

// 銀行口座・カードに紐付ける勘定科目の選択。

export function AccountCodeField({
  value,
  onChange,
  accounts,
}: {
  value: string;
  onChange: (code: string) => void;
  accounts: { code: string; name: string }[];
}) {
  return (
    <div>
      <label className="block text-sm font-medium text-slate-600 mb-1">紐付き勘定科目</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm"
      >
        <option value="">なし</option>
        {accounts.map((a) => (
          <option key={a.code} value={a.code}>
            {a.code} {a.name}
          </option>
        ))}
      </select>
    </div>
  );
}
