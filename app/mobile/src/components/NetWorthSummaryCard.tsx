// ホームの総資産サマリ（web 版 components/NetWorthSummaryCard.tsx と同じ）。
// KPI の対象月の時点で出す（時点は月末、今月なら今日。実物資産は評価額の推移の見積もり）。
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { fetchNetWorthSummary, type NetWorthSummary } from "../api";
import { yenShort } from "../format";
import { ASSETS_HELP } from "../shared/help-texts";
import { panelStyles } from "./styles";

/** 「2026年8月末時点」「2026年10月6日時点」 */
function asOfLabel(s: NetWorthSummary) {
  const [y, m, d] = s.asOf.split("-").map(Number);
  return s.isCurrentMonth ? `${y}年${m}月${d}日時点` : `${y}年${m}月末時点`;
}

export function NetWorthSummaryCard({
  period,
  refreshKey,
}: {
  period: string;
  refreshKey: number;
}) {
  const [data, setData] = useState<NetWorthSummary | null>(null);

  useEffect(() => {
    const [year, month] = period.split("-").map(Number);
    fetchNetWorthSummary(year, month)
      .then(setData)
      .catch(() => setData(null));
  }, [period, refreshKey]);

  if (!data) return null;
  return (
    <View style={panelStyles.card}>
      <Text style={panelStyles.title}>総資産サマリ（{asOfLabel(data)}）</Text>
      <Text style={panelStyles.note}>{ASSETS_HELP.netWorth}</Text>
      <View style={panelStyles.stats}>
        <View style={panelStyles.stat}>
          <Text style={panelStyles.statLabel}>総資産</Text>
          <Text style={[s.statValue, { color: "#059669" }]}>{yenShort(data.totalAssets)}</Text>
        </View>
        <View style={panelStyles.stat}>
          <Text style={panelStyles.statLabel}>総負債</Text>
          <Text style={[s.statValue, { color: "#e11d48" }]}>{yenShort(data.totalLiabilities)}</Text>
        </View>
        <View style={panelStyles.stat}>
          <Text style={panelStyles.statLabel}>純資産</Text>
          <Text style={[s.statValue, { color: data.netWorth >= 0 ? "#4f46e5" : "#dc2626" }]}>
            {/* 負のときは「−」の代わりに「債務超過」を付ける */}
            {data.netWorth < 0 ? `債務超過 ${yenShort(-data.netWorth)}` : yenShort(data.netWorth)}
          </Text>
        </View>
      </View>
      <View style={s.breakdown}>
        {data.breakdown
          .filter((b) => b.amount !== 0)
          .map((b) => (
            <Text key={b.key} style={s.breakdownItem}>
              {b.label}: <Text style={s.breakdownValue}>{yenShort(b.amount)}</Text>
            </Text>
          ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  statValue: { fontSize: 17, fontWeight: "700" },
  breakdown: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    borderTopWidth: 1,
    borderTopColor: "#f1f5f9",
    paddingTop: 8,
  },
  breakdownItem: { fontSize: 11, color: "#64748b" },
  breakdownValue: { color: "#334155", fontWeight: "600" },
});
