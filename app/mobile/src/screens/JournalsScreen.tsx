// 仕訳帳（web 版 /journals の一覧と同じ表示を閲覧のみで出す。仕訳の入力・承認・削除・証憑の添付は web 版）。
// 個人事業主モードは、実績から作った仕訳（GET /api/journals/auto）を出す（AutoJournals）。
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { fetchAutoJournals, fetchJournals, type AutoJournal, type ViewMode } from "../api";
import { BOOKS_HELP } from "../shared/help-texts";
import { Card, EmptyText, Notice, Pills } from "../components/ui";
import { fmtDate, MONTHS, yen } from "../format";
import { displayName } from "../shared/display-name";
import { useFiscalYear } from "../fiscal-year";
import { screenStyles } from "../components/styles";

// web 版と同じ区分名
const APPROVAL_LABELS: Record<string, { label: string; bg: string; color: string }> = {
  draft: { label: "下書き", bg: "#f1f5f9", color: "#64748b" },
  pending: { label: "承認待ち", bg: "#fef3c7", color: "#b45309" },
  approved: { label: "承認済", bg: "#dcfce7", color: "#15803d" },
  rejected: { label: "差戻し", bg: "#fee2e2", color: "#b91c1c" },
};
const PAYMENT_LABELS: Record<string, string> = {
  cash: "現金",
  bank: "銀行振込",
  card: "クレジット",
  transfer: "口座引落",
};
const TAX_LABELS: Record<string, string> = {
  taxable: "課税",
  exempt: "非課税",
  non_taxable: "不課税",
};

type Props = { viewMode: ViewMode };

export function JournalsScreen({ viewMode }: Props) {
  return viewMode === "sole" ? <AutoJournals /> : <ManualJournals viewMode={viewMode} />;
}

const bookAccountLabel = (a: AutoJournal["lines"][number]["account"]) =>
  a.sub ? `${a.name}（${a.sub}）` : a.name;

// 月ごとに読む。年は画面上部のサブヘッダーの対象年度（全画面で共通）で、ここでは月だけを選ぶ
function useMonthly<T>(fetcher: (year: number, month: number) => Promise<T>, empty: T) {
  const year = useFiscalYear();
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  // fetcher と empty は、画面ごとに決まった値（読み直すのは年と月が変わったときだけ）
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await fetcher(year, month));
    } catch (e) {
      setError(e instanceof Error ? e.message : "取得に失敗しました");
      setData(empty);
    }
  }, [fetcher, empty, year, month]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  return { month, setMonth, data, error, load };
}

// 仕訳帳の外枠（説明・月の選択・件数・読み込み中と空の表示）
function JournalList({
  notice,
  month,
  onMonthChange,
  total,
  error,
  warning,
  loading,
  emptyText,
  onReload,
  children,
}: {
  notice: string;
  month: number;
  onMonthChange: (month: number) => void;
  total: number;
  error: string | null;
  warning?: string | null;
  loading: boolean;
  emptyText: string;
  onReload: () => Promise<void>;
  children: ReactNode[];
}) {
  const [refreshing, setRefreshing] = useState(false);
  return (
    <ScrollView
      style={screenStyles.root}
      contentContainerStyle={screenStyles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={async () => {
            setRefreshing(true);
            await onReload();
            setRefreshing(false);
          }}
        />
      }
    >
      <Notice>{notice}</Notice>
      <Pills
        options={MONTHS.map((m) => ({ value: m, label: `${m}月` }))}
        value={month}
        onChange={onMonthChange}
      />
      <Text style={s.count}>{total}件</Text>
      {error && <Notice tone="error">{error}</Notice>}
      {warning && <Notice>{warning}</Notice>}

      {loading ? (
        <ActivityIndicator color="#4f46e5" style={{ marginTop: 32 }} />
      ) : children.length === 0 ? (
        <EmptyText>{emptyText}</EmptyText>
      ) : (
        children
      )}
    </ScrollView>
  );
}

// 摘要と金額（借方の合計）、借方・貸方の行
function JournalBody({
  description,
  lines,
}: {
  description: string;
  lines: { side: string; code: string; label: string; amount: number }[];
}) {
  const debits = lines.filter((l) => l.side === "debit");
  const credits = lines.filter((l) => l.side === "credit");
  return (
    <>
      <View style={s.titleRow}>
        <Text style={s.desc}>{description}</Text>
        <Text style={s.total}>{yen(debits.reduce((acc, l) => acc + l.amount, 0))}</Text>
      </View>
      {[...debits, ...credits].map((l, i) => (
        <View key={i} style={[s.line, l.side === "debit" ? s.lineDebit : s.lineCredit]}>
          <Text style={[s.side, { color: l.side === "debit" ? "#2563eb" : "#ea580c" }]}>
            {l.side === "debit" ? "借方" : "貸方"}
          </Text>
          <Text style={s.account} numberOfLines={1}>
            <Text style={s.code}>{l.code} </Text>
            {l.label}
          </Text>
          <Text style={s.amount}>{yen(l.amount)}</Text>
        </View>
      ))}
    </>
  );
}

const NO_AUTO_JOURNALS: Awaited<ReturnType<typeof fetchAutoJournals>> = {
  data: [],
  total: 0,
  skippedJournals: [],
};
const NO_JOURNALS: Awaited<ReturnType<typeof fetchJournals>> = { data: [], total: 0 };

// 個人事業主モード: 実績から作った仕訳（入力はできない）
function AutoJournals() {
  const { month, setMonth, data, error, load } = useMonthly(fetchAutoJournals, NO_AUTO_JOURNALS);
  const skipped = data?.skippedJournals.length ?? 0;

  return (
    <JournalList
      notice={BOOKS_HELP.journal}
      month={month}
      onMonthChange={setMonth}
      total={data?.total ?? 0}
      error={error}
      warning={
        skipped > 0 ? `含めていない仕訳が ${skipped} 件あります。${BOOKS_HELP.skipped}` : null
      }
      loading={data === null}
      emptyText={BOOKS_HELP.empty}
      onReload={load}
    >
      {(data?.data ?? []).map((j) => (
        <Card key={j.no}>
          <View style={s.head}>
            <Text style={s.date}>
              {j.no}・{j.date.replace(/-/g, "/")}
            </Text>
          </View>
          <JournalBody
            description={j.description}
            lines={j.lines.map((l) => ({
              side: l.side,
              code: l.account.code,
              label: bookAccountLabel(l.account),
              amount: l.amount,
            }))}
          />
        </Card>
      ))}
    </JournalList>
  );
}

function ManualJournals({ viewMode }: Props) {
  const { month, setMonth, data, error, load } = useMonthly(fetchJournals, NO_JOURNALS);

  return (
    <JournalList
      notice="仕訳の入力・承認・削除と証憑の添付は Web 版から行ってください（モバイルでは閲覧のみ）。"
      month={month}
      onMonthChange={setMonth}
      total={data?.total ?? 0}
      error={error}
      loading={data === null}
      emptyText="仕訳データがありません。"
      onReload={load}
    >
      {(data?.data ?? []).map((e) => {
        const ap = APPROVAL_LABELS[e.approvalStatus ?? "approved"] ?? APPROVAL_LABELS.approved;
        const notes = e.details.filter((d) => d.note).map((d) => d.note);
        return (
          <Card key={e.id}>
            <View style={s.head}>
              <Text style={s.date}>{fmtDate(e.transactionDate)}</Text>
              <Text style={s.tag}>{PAYMENT_LABELS[e.paymentMethod] ?? e.paymentMethod}</Text>
              <Text style={[s.tag, s.tagTax]}>{TAX_LABELS[e.taxCategory] ?? e.taxCategory}</Text>
              <Text style={[s.status, { backgroundColor: ap.bg, color: ap.color }]}>
                {ap.label}
              </Text>
            </View>
            <JournalBody
              description={e.description}
              lines={e.details.map((d) => ({
                side: d.side,
                code: d.account.code,
                label: displayName(d.account, viewMode),
                amount: Number(d.amount),
              }))}
            />
            {notes.length > 0 && <Text style={s.note}>{notes.join(" / ")}</Text>}
            {e.receipts.length > 0 && (
              <Text style={s.note}>📎 証憑 {e.receipts.map((r) => r.fileName).join("、")}</Text>
            )}
          </Card>
        );
      })}
    </JournalList>
  );
}

const s = StyleSheet.create({
  count: { fontSize: 11, color: "#94a3b8", marginVertical: 6 },
  head: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  date: { fontSize: 11, color: "#94a3b8" },
  tag: {
    fontSize: 10,
    color: "#475569",
    backgroundColor: "#f1f5f9",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: "hidden",
  },
  tagTax: { color: "#4f46e5", backgroundColor: "#eef2ff" },
  status: {
    fontSize: 10,
    fontWeight: "600",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: "hidden",
  },
  titleRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginVertical: 6,
    gap: 8,
  },
  desc: { fontSize: 13, fontWeight: "600", color: "#334155", flex: 1 },
  total: { fontSize: 14, fontWeight: "700", color: "#1e293b" },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 5,
    paddingHorizontal: 6,
  },
  lineDebit: { backgroundColor: "#eff6ff66" },
  lineCredit: { backgroundColor: "#fff7ed66" },
  side: { fontSize: 11, fontWeight: "700", width: 30 },
  account: { fontSize: 12, color: "#475569", flex: 1 },
  code: { fontSize: 10, color: "#94a3b8" },
  amount: { fontSize: 12, fontWeight: "600", color: "#334155" },
  note: { fontSize: 11, color: "#94a3b8", marginTop: 6 },
});
