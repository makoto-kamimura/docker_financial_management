// 個人事業主モードの貸借対照表（青色申告決算書の形。期首と期末を並べる）と、決算の前に確かめること。
import { InfoNote } from "@/components/Explain";
import { type BalanceSheetView, type SheetRow } from "./statements";

const yen = (v: number) => v.toLocaleString("ja-JP", { style: "currency", currency: "JPY" });

function Side({
  title,
  rows,
  total,
  totalLabel,
}: {
  title: string;
  rows: SheetRow[];
  total: { opening: number; closing: number };
  totalLabel: string;
}) {
  return (
    <div>
      <h3 className="text-sm font-semibold text-slate-700 mb-2 border-b border-slate-200 pb-1">
        {title}
      </h3>
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-400">
          <tr>
            <th className="text-left pb-1 font-medium">科目名</th>
            <th className="text-right pb-1 font-medium w-28">期首</th>
            <th className="text-right pb-1 font-medium w-28">期末</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-50">
          {rows.map((r) => (
            <tr key={r.key} className="hover:bg-slate-50/60">
              <td className="py-1.5 text-slate-700 text-xs">{r.name}</td>
              <td className="py-1.5 text-right text-slate-500 tabular-nums">
                {r.opening === null ? "" : yen(r.opening)}
              </td>
              <td className="py-1.5 text-right font-medium text-slate-800 tabular-nums">
                {yen(r.total)}
              </td>
            </tr>
          ))}
          <tr className="font-semibold border-t-2 border-slate-300">
            <td className="py-2 text-slate-800">{totalLabel}</td>
            <td className="py-2 text-right text-slate-600 tabular-nums">{yen(total.opening)}</td>
            <td className="py-2 text-right text-slate-800 tabular-nums">{yen(total.closing)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function ClosingNotices({ notices }: { notices: string[] }) {
  if (notices.length === 0) return null;
  return (
    <InfoNote title="決算を確定する前に確かめてください">
      <ul className="mt-1 list-disc pl-4 space-y-1">
        {notices.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
    </InfoNote>
  );
}

export function BusinessBalanceSheet({ sheet }: { sheet: BalanceSheetView }) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <Side title="資産の部" rows={sheet.left} total={sheet.leftTotal} totalLabel="合計" />
      <Side title="負債・資本の部" rows={sheet.right} total={sheet.rightTotal} totalLabel="合計" />
    </div>
  );
}
