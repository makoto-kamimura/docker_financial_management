"use client";

// カード・電子マネーの明細パネル（明細一覧とカレンダー）。カード・電子マネー管理のタブから、
// 実績管理の「履歴」「カレンダー」（出どころにカード・電子マネーを選んだとき）へ移設した。
// 表示するカードは呼び出し側が選ぶ（null で「すべてのカード・電子マネー」。カレンダーでは、
// すべてのカードのときは登録フォームでカードを選ぶ）。
// 科目付け（付けた明細がそのまま実績）・チャージ先・固定決済・削除と、日付を選んでの
// 利用・返金の登録ができる（API は /api/linked-accounts/{id}/transactions ほか、移設前と同じ）。

import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { DayAmounts, MonthCalendar } from "@/components/MonthCalendar";
import { DirectedAmount } from "@/components/DirectedAmount";
import { invalidateActuals } from "@/lib/client/invalidate-actuals";
import { categoryPayload, EntryCategoryField } from "@/components/EntryCategoryField";
import { useState, useMemo } from "react";
import { Trash2 } from "lucide-react";
import { InfoNote, SectionLead, TermDetails } from "@/components/Explain";
import { CARD_HELP, CARD_TERMS } from "@/lib/shared/help-texts";
import { ChargeLinkModal } from "@/components/ChargeLinkModal";
import { ShopChargeBadge, type ShopChargeSummary } from "@/components/ShopChargeBadge";
import {
  LINKED_ACCOUNT_TYPE_LABELS,
  isChargeableType,
  type LinkedAccountType,
} from "@/lib/shared/linked-account-type";
import { TXN_SOURCE_LABEL as SOURCE_LABELS } from "@/lib/shared/labels";
import { setFiscalYear, useFiscalYear } from "@/lib/client/use-fiscal-year";
import { Notice } from "@/components/ui";
import {
  LedgerBadge,
  LedgerMoreSection,
  LedgerTable,
  BusinessTag,
  useLedgerHistory,
  type LedgerStatus,
} from "@/components/LedgerTable";
import { yen, yenAbs } from "@/lib/common/format";
import { flowLabel, flowSide } from "@/lib/shared/amount-direction";
import { useActualsScope, useViewMode } from "@/lib/client/use-view-mode";
import { withScope } from "@/lib/shared/business-use";

// ── 型 ──────────────────────────────────────────────────────────
type CardAccount = {
  id: number;
  name: string;
  /** クレジット / デビット / プリペイド / 電子マネー（lib/shared/linked-account-type.ts） */
  type: LinkedAccountType;
  institution: string;
  lastFour: string | null;
  note?: string | null;
  account?: { id: number; code: string; name: string } | null;
  /** このカードをチャージ先に指定している明細の件数（カード明細 ＋ 銀行明細） */
  chargeSourceCount?: number;
};
type CategoryAccount = { id: number; code: string; name: string; category: string };
type Txn = {
  businessUse?: boolean;
  businessRatio?: number | null;
  id: number;
  /** 明細のカード（すべてのカードを表示しているときは行ごとに違う） */
  accountId: number;
  date: string;
  description: string;
  amount: number;
  source: "MANUAL" | "CSV" | "SYNC";
  categoryAccountId: number | null;
  categoryAccount: { id: number; code: string; name: string } | null;
  /** 他カード・電子マネーへのチャージ（資金移動）の場合のチャージ先。値があれば科目を付けず、実績に入らない */
  transferToAccountId: number | null;
  transferToAccount: { id: number; name: string } | null;
  /**
   * チャージ元の明細と、チャージ先に入った明細を対にする識別子。
   * transferToAccountId が無いのにこれだけ持つ行は「チャージ先に入った入金側」で、
   * こちらも収入として計上しない（チャージ元と合わせて二重に効くため）。
   */
  chargeGroupId: string | null;
  /** 明細分け（通販の注文）に紐付いていれば、その注文の要約。商品ごとの行が実績になり、明細そのものには科目を付けない */
  shopCharge?: ShopChargeSummary | null;
};
// チャージの自動判定ルール（card_transfer_rules）
type CardTransferRule = {
  id: number;
  accountId: number;
  keyword: string;
  transferToAccountId: number;
  account: { id: number; name: string };
  transferToAccount: { id: number; name: string };
};
// ── 定数 ────────────────────────────────────────────────────────
const now = new Date();

// category は科目（"" = 自動。components/EntryCategoryField.tsx）
const BLANK_CAL_FORM = {
  description: "",
  amount: "",
  type: "charge" as "charge" | "refund",
  category: "",
  /** すべてのカードの表示で登録するときのカード（文字列で保持して未選択も許す） */
  accountId: "",
};

// 電子マネー・プリペイドはカード番号が無く、明細も「チャージ残高からの支払い」なので文言を切り替える
const ACCOUNT_TYPE_LABEL = LINKED_ACCOUNT_TYPE_LABELS;

// カードの固定決済（毎月このカードで決済されるサブスク等）。銀行口座は持たない
type CardRecurring = {
  id: number;
  accountId: number;
  label: string;
  amount: number;
  day: number;
  categoryAccountId: number | null;
};

type Props = {
  view: "list" | "calendar";
  /** 表示するカード・電子マネー（呼び出し側のセレクタで選ぶ。null はすべて） */
  accountId: number | null;
  /** 一覧の最初の状態の絞り込み（取り込みの結果から「未割り当て」で開くとき） */
  initialStatus?: LedgerStatus;
};

export function CardTransactionsPanel({ view, accountId, initialStatus }: Props) {
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  // 明細の一覧（30 件ずつ。状態・科目・事業利用で絞り込める。LedgerTable.tsx の useLedgerHistory）
  const history = useLedgerHistory<Txn>({
    kind: "CARD",
    accountId,
    mode: useViewMode(),
    initialStatus,
  });
  // ── カレンダー ────────────────────────────────────────────────
  // カレンダーの年は対象年度（左のメニュー）に合わせる。月を送って年をまたいだら、対象年度も変える
  const viewYear = useFiscalYear();
  const setViewYear = (v: number | ((y: number) => number)) =>
    setFiscalYear(typeof v === "function" ? v(viewYear) : v);
  const [viewMonth, setViewMonth] = useState(now.getMonth() + 1);
  const [selectedDay, setSelectedDay] = useState<number | null>(now.getDate());
  const [calForm, setCalForm] = useState(BLANK_CAL_FORM);
  const [calSaving, setCalSaving] = useState(false);

  // ── データ取得 ──────────────────────────────────────────────
  const scope = useActualsScope();
  const { data: accounts } = useQuery({
    queryKey: ["linked-accounts", scope],
    enabled: scope !== null,
    queryFn: async (): Promise<CardAccount[]> => {
      const list = ((await (await fetch(withScope("/api/linked-accounts", scope!))).json()).data ??
        []) as CardAccount[];
      return list;
    },
  });

  // カレンダーは月ごとに日へまとめるため、カードの明細をまとめて読む。
  // カードごとに取り（キーは 1 枚のときと同じ）、すべてのカードのときは合わせて並べる
  const calendarIds =
    view !== "calendar" ? [] : accountId !== null ? [accountId] : (accounts ?? []).map((a) => a.id);
  const txnQueries = useQueries({
    queries: calendarIds.map((id) => ({
      queryKey: ["card-txns", id],
      queryFn: async (): Promise<Txn[]> =>
        (await (await fetch(`/api/linked-accounts/${id}/transactions`)).json()).data ?? [],
    })),
  });
  const txnsLoaded =
    (accountId !== null || accounts !== undefined) && txnQueries.every((q) => q.data);
  const updatedKey = txnQueries.map((q) => q.dataUpdatedAt).join(",");
  const txns = useMemo(
    () => (txnsLoaded ? txnQueries.flatMap((q) => q.data ?? []) : undefined),
    // 各カードの取得結果が変わったときだけまとめ直す
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [txnsLoaded, updatedKey],
  );

  const { data: categoryAccounts } = useQuery({
    queryKey: ["accounts"],
    queryFn: async (): Promise<CategoryAccount[]> =>
      (await (await fetch("/api/accounts")).json()).data ?? [],
  });

  // このカードの固定決済（毎月の支払い項目。すべてのカードなら全カード分）。
  // 明細一覧の「固定決済」列の登録済み判定に使う
  const byAccount = accountId !== null ? `?accountId=${accountId}` : "";
  const { data: recurringPayments } = useQuery({
    queryKey: ["card-recurring", accountId ?? "all"],
    queryFn: async (): Promise<CardRecurring[]> =>
      (await (await fetch(`/api/card-recurring-payments${byAccount}`)).json()).data ?? [],
  });
  // チャージの自動判定ルール。表示中のカードに紐付いたものだけを見る
  // （同じ摘要が別のカードでは通常の利用を指すことがあるため。すべてのカードならカード名を添えて全部出す）
  const { data: transferRules } = useQuery({
    queryKey: ["card-transfer-rules", accountId ?? "all"],
    queryFn: async (): Promise<CardTransferRule[]> =>
      (await (await fetch(`/api/card-transfer-rules${byAccount}`)).json()).data ?? [],
  });

  const categorizableAccounts = useMemo(
    () =>
      (categoryAccounts ?? []).filter((a) => ["REVENUE", "COGS", "EXPENSE"].includes(a.category)),
    [categoryAccounts],
  );
  // カレンダーで登録するカード（すべてのカードのときはフォームで選んだカード）
  const calAccountId = accountId ?? (calForm.accountId ? Number(calForm.accountId) : null);
  const calAccount = (accounts ?? []).find((a) => a.id === calAccountId) ?? null;
  const isEMoney = calAccount?.type === "E_MONEY";
  const accountNameById = (id: number) => accounts?.find((a) => a.id === id)?.name ?? "";

  const byDay = useMemo(() => {
    const map = new Map<number, Txn[]>();
    for (const t of txns ?? []) {
      const d = new Date(t.date);
      if (d.getFullYear() !== viewYear || d.getMonth() + 1 !== viewMonth) continue;
      const day = d.getDate();
      (map.get(day) ?? map.set(day, []).get(day)!).push(t);
    }
    return map;
  }, [txns, viewYear, viewMonth]);
  const selectedEntries = selectedDay ? (byDay.get(selectedDay) ?? []) : [];

  // ── ハンドラ ────────────────────────────────────────────────

  async function deleteTxn(t: Txn) {
    const res = await fetch(`/api/linked-accounts/${t.accountId}/transactions?txnId=${t.id}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      setMsg(`削除に失敗しました: ${err.error ?? "エラー"}`);
    }
    qc.invalidateQueries({ queryKey: ["card-txns"] });
    invalidateActuals(qc);
  }

  // ── 明細から固定決済（毎月このカードで決済される支払い）を登録する ─────
  // 銀行口座は指定しない。カード払いは利用時点で現金が動かず、実際の出金はカード全体の
  // 引き落とし 1 本にまとまるため、口座を紐付けると資金繰りに同じ支出が二重で乗る。
  const normalizeLabel = (s: string) => s.trim().toLowerCase();
  // 同じカードに摘要が一致する固定決済があれば「登録済み」として扱う（銀行管理の一覧と同じ判定）
  const recurringByLabel = useMemo(() => {
    const m = new Map<string, CardRecurring>();
    for (const r of recurringPayments ?? []) {
      const label = normalizeLabel(r.label);
      const key = `${r.accountId}:${label}`;
      if (label && !m.has(key)) m.set(key, r);
    }
    return m;
  }, [recurringPayments]);
  const matchedRecurring = (t: Txn) =>
    recurringByLabel.get(`${t.accountId}:${normalizeLabel(t.description)}`) ?? null;
  const differsFromTxn = (r: CardRecurring, t: Txn) =>
    r.day !== new Date(t.date).getDate() ||
    Math.round(Number(r.amount)) !== Math.round(Math.abs(t.amount));

  async function registerRecurringFromTxn(t: Txn) {
    const day = new Date(t.date).getDate();
    const res = await fetch("/api/card-recurring-payments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        accountId: t.accountId,
        label: t.description,
        day,
        amount: Math.abs(t.amount),
        // 明細に付いている科目をそのまま引き継ぐ（未紐付けなら後から設定する）
        categoryAccountId: t.categoryAccountId,
      }),
    });
    if (res.ok) {
      setMsg(
        `毎月${day}日の固定決済として登録しました。カード・電子マネー管理のフロー図にも表示されます。`,
      );
      qc.invalidateQueries({ queryKey: ["card-recurring"] });
      qc.invalidateQueries({ queryKey: ["card-flow"] });
    } else {
      const err = await res.json().catch(() => ({}));
      setMsg(`登録に失敗しました: ${typeof err.error === "string" ? err.error : "エラー"}`);
    }
  }

  // 登録済みの固定決済を、この明細の日付・金額で書き換える
  async function rewriteRecurringFromTxn(r: CardRecurring, t: Txn) {
    const day = new Date(t.date).getDate();
    const amount = Math.round(Math.abs(t.amount));
    const ok = confirm(
      `「${r.label}」は毎月${r.day}日・${yen(Number(r.amount))}で登録済みです。\n` +
        `この明細の内容（毎月${day}日・${yen(amount)}）で書き換えますか？`,
    );
    if (!ok) return;
    const res = await fetch(`/api/card-recurring-payments/${r.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ day, amount }),
    });
    if (res.ok) {
      setMsg(`毎月${day}日・${yen(amount)}に書き換えました。`);
      qc.invalidateQueries({ queryKey: ["card-recurring"] });
      qc.invalidateQueries({ queryKey: ["card-flow"] });
    } else {
      const err = await res.json().catch(() => ({}));
      setMsg(`書き換えに失敗しました: ${typeof err.error === "string" ? err.error : "エラー"}`);
    }
  }

  // 固定決済の登録を取り消す（明細そのものは残る）
  async function deleteRecurring(r: CardRecurring) {
    if (!confirm(`「${r.label}」の固定決済の登録を解除しますか？`)) return;
    const res = await fetch(`/api/card-recurring-payments/${r.id}`, { method: "DELETE" });
    if (res.ok) {
      setMsg("固定決済の登録を解除しました。");
      qc.invalidateQueries({ queryKey: ["card-recurring"] });
      qc.invalidateQueries({ queryKey: ["card-flow"] });
    } else setMsg("解除に失敗しました。");
  }

  // 科目を付けると、その明細がそのまま実績になる。付けた科目は学習し、
  // 同じ摘要でまだ未割り当ての明細にも同じ科目を付ける
  async function setTxnCategory(txnId: number, categoryAccountId: number | null) {
    const res = await fetch(`/api/card-transactions/${txnId}/categorize`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryAccountId, learn: categoryAccountId !== null }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMsg(`科目の変更に失敗しました: ${json.error ?? "エラー"}`);
    } else if ((json.updatedSiblingCount ?? 0) > 0) {
      setMsg(`同じ摘要の未割り当ての明細 ${json.updatedSiblingCount} 件にも同じ科目を付けました。`);
    }
    qc.invalidateQueries({ queryKey: ["card-txns"] });
    invalidateActuals(qc);
  }

  // ── 明細をチャージ（資金移動）に指定する ─────────────────────────
  // 明細 1 件ずつの指定。数百件まとめて指定したいときは摘要キーワードの一括指定を使う。
  // チャージ先に選べるのは残高を持つ決済手段（デビット・プリペイド・電子マネー）だけで、
  // クレジットカードは後払いなので入金先にならない。明細のカード自身は除く。
  const chargeableAccounts = useMemo(
    () => (accounts ?? []).filter((a) => isChargeableType(a.type)),
    [accounts],
  );
  const chargeTargetsFor = (t: Txn) => chargeableAccounts.filter((a) => a.id !== t.accountId);
  // 明細 id -> 選択中のチャージ先（「指定」を押すまでは送らない）
  const [txnChargeTarget, setTxnChargeTarget] = useState<Record<number, string>>({});
  // 「指定」を押したときに開く紐付けモーダル（チャージ先の履歴から対になる明細を選ぶ）
  const [chargeLink, setChargeLink] = useState<{ txn: Txn; target: CardAccount } | null>(null);

  // チャージ（デビット・プリペイド・電子マネーへの資金移動）の指定・解除。
  // 指定した明細は収入・支出に計上されなくなる（実際の支出はチャージ先の利用明細で計上する）。
  // pairTxnId を渡すと、チャージ先に入った明細と対にして、そちらも収支の対象外にする。
  async function setTxnTransfer(
    txnId: number,
    transferToAccountId: number | null,
    pairTxnId: number | null = null,
  ) {
    const res = await fetch(`/api/card-transactions/${txnId}/transfer`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transferToAccountId, pairTxnId }),
    });
    if (res.ok) {
      setMsg(
        transferToAccountId === null
          ? "チャージの指定を解除しました。科目を付けられるようになります。"
          : pairTxnId !== null
            ? "チャージ先の明細と紐付けました。両方とも収入・支出には計上されません。"
            : "チャージ（資金移動）に指定しました。収入・支出には計上されません。",
      );
    } else {
      const err = await res.json().catch(() => ({}));
      setMsg(`変更に失敗しました: ${typeof err.error === "string" ? err.error : "エラー"}`);
    }
    // 紐付けた入金明細はチャージ先のカードのものなので、全カードの明細を取り直す
    qc.invalidateQueries({ queryKey: ["card-txns"] });
    qc.invalidateQueries({ queryKey: ["charge-candidates"] });
    // チャージはサマリのフロー図（カード → チャージ先）の元データでもある
    qc.invalidateQueries({ queryKey: ["card-flow"] });
  }

  // 自動判定ルールの削除。既にチャージ指定済みの明細はそのまま残る
  async function deleteTransferRule(ruleId: number) {
    if (!window.confirm("このルールを削除します。以後の CSV 取込では自動判定されなくなります。"))
      return;
    const res = await fetch(`/api/card-transfer-rules?id=${ruleId}`, { method: "DELETE" });
    if (res.ok) {
      setMsg("ルールを削除しました。指定済みの明細はそのまま残ります。");
      qc.invalidateQueries({ queryKey: ["card-transfer-rules"] });
    } else setMsg("ルールの削除に失敗しました。");
  }

  // ── カレンダーハンドラ ───────────────────────────────────────
  function prevMonth() {
    if (viewMonth === 1) {
      setViewYear((y) => y - 1);
      setViewMonth(12);
    } else {
      setViewMonth((m) => m - 1);
    }
    setSelectedDay(null);
  }
  function nextMonth() {
    if (viewMonth === 12) {
      setViewYear((y) => y + 1);
      setViewMonth(1);
    } else {
      setViewMonth((m) => m + 1);
    }
    setSelectedDay(null);
  }

  async function submitCalManual(e: { preventDefault(): void }) {
    e.preventDefault();
    if (calAccountId === null || !selectedDay) return;
    setCalSaving(true);
    const rawAmt = Number(calForm.amount);
    const amount = calForm.type === "charge" ? Math.abs(rawAmt) : -Math.abs(rawAmt);
    const dateStr = `${viewYear}-${String(viewMonth).padStart(2, "0")}-${String(selectedDay).padStart(2, "0")}`;
    const res = await fetch(`/api/linked-accounts/${calAccountId}/transactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        date: dateStr,
        description: calForm.description,
        amount,
        ...categoryPayload(calForm.category),
      }),
    });
    if (res.ok) {
      // 続けて同じカードに登録できるよう、選んだカードは残す
      setCalForm({ ...BLANK_CAL_FORM, accountId: calForm.accountId });
      qc.invalidateQueries({ queryKey: ["card-txns", calAccountId] });
      invalidateActuals(qc);
    } else {
      const err = await res.json().catch(() => ({}));
      setMsg(err.error ?? "登録に失敗しました");
    }
    setCalSaving(false);
  }

  return (
    <>
      {msg && (
        <Notice tone="info" onClose={() => setMsg(null)} className="mb-4">
          {msg}
        </Notice>
      )}

      {view === "list" && (
        <>
          {/* 取込時に自動でチャージ扱いにするルール（card_transfer_rules）。
              一括指定フォームは廃止し、指定は明細一覧の「チャージ先」列で 1 件ずつ行う。
              過去に保存したルールは以後の CSV 取込にも効き続けるため、確認と削除だけ残す。 */}
          {(transferRules ?? []).length > 0 && (
            <div className="card p-4 mb-4">
              <h3 className="text-sm font-semibold text-slate-700 mb-1">
                取込時に自動でチャージ扱いにするルール
              </h3>
              <SectionLead>
                {CARD_HELP.transferRules}
                個別の指定は、下の一覧の「チャージ先」列から行います。
              </SectionLead>
              <ul className="flex flex-wrap gap-2">
                {(transferRules ?? []).map((r) => (
                  <li
                    key={r.id}
                    className="flex items-center gap-1.5 text-xs bg-slate-50 border border-slate-200 rounded px-2 py-1"
                  >
                    <span className="text-slate-600">
                      {accountId === null && `${r.account.name}: `}
                      {r.keyword} → {r.transferToAccount.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => deleteTransferRule(r.id)}
                      className="text-slate-300 hover:text-red-500"
                      aria-label="ルールを削除"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* チャージを「未割り当て」から外している理由も、ここで示す */}
          <InfoNote className="mb-2">
            {CARD_HELP.list}
            {history.status === "unassigned" && <> {CARD_HELP.postFilter}</>}
          </InfoNote>
          <TermDetails terms={CARD_TERMS} className="mb-3" />

          {/* 明細（実績管理の履歴の共通の表: components/LedgerTable.tsx） */}
          <LedgerTable
            total={history.total}
            offset={history.offset}
            pageSize={history.pageSize}
            onPageChange={history.setOffset}
            toolbar={history.toolbar}
            emptyText={history.filtered ? "この条件に一致する明細はありません" : "明細がありません"}
            rows={history.rows.map((t) => {
              // 摘要が一致する固定決済があれば「登録済み」表示に切り替える
              const registered = matchedRecurring(t);
              const excluded = Boolean(t.transferToAccountId || t.chargeGroupId || t.shopCharge);
              const chargeTargets = chargeTargetsFor(t);
              return {
                key: t.id,
                date: new Date(t.date).toLocaleDateString("ja-JP"),
                account: accountNameById(t.accountId),
                description: (
                  <>
                    {t.description}
                    <BusinessTag businessUse={t.businessUse} businessRatio={t.businessRatio} />
                  </>
                ),
                amount: yenAbs(t.amount),
                // カードは利用＝正（支出）、返金＝負
                tone: flowSide("card", t.amount),
                directionLabel: flowLabel("card", t.amount),
                category: (
                  <>
                    {/* チャージは資金の移動なので科目に紐付けない（二重計上の防止）。
                        明細分けに紐付いた明細は、商品ごとの行が実績になる */}
                    {t.shopCharge ? (
                      <ShopChargeBadge charge={t.shopCharge} />
                    ) : t.transferToAccountId ? (
                      <span className="inline-flex items-center gap-1">
                        <span className="text-xs bg-sky-50 text-sky-700 px-1.5 py-0.5 rounded whitespace-nowrap">
                          チャージ
                        </span>
                        {t.transferToAccount && (
                          <span className="text-xs text-slate-500 whitespace-nowrap">
                            → {t.transferToAccount.name}
                          </span>
                        )}
                      </span>
                    ) : t.chargeGroupId ? (
                      // チャージ元の明細と対にした入金側。こちらも収支には計上しない
                      <span className="inline-flex items-center gap-1">
                        <span className="text-xs bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded whitespace-nowrap">
                          チャージ入金
                        </span>
                        <button
                          onClick={() => setTxnTransfer(t.id, null)}
                          className="text-xs text-slate-400 hover:text-red-600 whitespace-nowrap"
                        >
                          解除
                        </button>
                      </span>
                    ) : (
                      <select
                        value={t.categoryAccountId ?? ""}
                        onChange={(e) =>
                          setTxnCategory(
                            t.id,
                            e.target.value === "" ? null : Number(e.target.value),
                          )
                        }
                        className="text-xs border border-slate-200 rounded px-1.5 py-1 bg-white disabled:bg-slate-50 disabled:text-slate-400 min-w-32"
                      >
                        <option value="">未割り当て</option>
                        {categorizableAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.code} {a.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                ),
                status: (
                  <>
                    <LedgerBadge>{SOURCE_LABELS[t.source] ?? t.source}</LedgerBadge>
                    {!excluded && (
                      <LedgerBadge tone={t.categoryAccountId !== null ? "emerald" : "amber"}>
                        {t.categoryAccountId !== null ? "実績" : "未割り当て"}
                      </LedgerBadge>
                    )}
                    {t.transferToAccountId && (
                      <LedgerBadge tone={t.chargeGroupId ? "emerald" : "slate"}>
                        {t.chargeGroupId
                          ? "チャージ（履歴と紐付け済み）"
                          : "チャージ（履歴と未紐付け）"}
                      </LedgerBadge>
                    )}
                    {registered && <LedgerBadge tone="indigo">固定決済</LedgerBadge>}
                    {t.shopCharge && (
                      <LedgerBadge tone={t.shopCharge.uncategorizedCount > 0 ? "amber" : "emerald"}>
                        {t.shopCharge.uncategorizedCount > 0
                          ? "明細分け（科目なしあり）"
                          : "明細分け"}
                      </LedgerBadge>
                    )}
                  </>
                ),
                more: (
                  <>
                    <LedgerMoreSection title="チャージ先">
                      {t.transferToAccountId ? (
                        <div className="flex flex-col gap-1">
                          <span className="text-xs text-slate-600 whitespace-nowrap">
                            {t.transferToAccount?.name ?? "指定済み"}
                          </span>
                          {/* チャージ先の入金明細と対になっているかを示す */}
                          <span
                            className={`text-[10px] whitespace-nowrap ${t.chargeGroupId ? "text-emerald-600" : "text-slate-400"}`}
                            title={
                              t.chargeGroupId
                                ? "チャージ先の明細と紐付け済みです"
                                : "チャージ先の入金明細とは紐付いていません（チャージ先に入金の記録が無い場合はこのままで構いません）"
                            }
                          >
                            {t.chargeGroupId ? "履歴と紐付け済み" : "履歴と未紐付け"}
                          </span>
                          <button
                            onClick={() => setTxnTransfer(t.id, null)}
                            className="text-xs text-slate-400 hover:text-red-600 text-left whitespace-nowrap"
                          >
                            解除
                          </button>
                        </div>
                      ) : t.chargeGroupId || t.shopCharge ? (
                        // 入金側は自分ではチャージ先を持たない（相手のチャージ元が持つ）。
                        // 明細分けに紐付いた明細（通販の支払い）もチャージにしない
                        <span className="text-xs text-slate-400">対象外</span>
                      ) : chargeTargets.length === 0 ? (
                        <span className="text-xs text-slate-300 whitespace-nowrap">
                          チャージ先未登録
                        </span>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <select
                            value={txnChargeTarget[t.id] ?? ""}
                            onChange={(e) =>
                              setTxnChargeTarget((m) => ({ ...m, [t.id]: e.target.value }))
                            }
                            className="text-xs border border-slate-200 rounded px-1.5 py-1 bg-white min-w-32"
                          >
                            <option value="">チャージ先を選ぶ</option>
                            {chargeTargets.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name}（{ACCOUNT_TYPE_LABEL[a.type]}）
                              </option>
                            ))}
                          </select>
                          {/* チャージ先の履歴から対になる明細を選べるようモーダルを挟む */}
                          <button
                            onClick={() => {
                              const target = chargeTargets.find(
                                (a) => a.id === Number(txnChargeTarget[t.id]),
                              );
                              if (target) setChargeLink({ txn: t, target });
                            }}
                            disabled={!txnChargeTarget[t.id]}
                            className="text-xs text-indigo-600 hover:text-indigo-700 text-left disabled:text-slate-300 disabled:cursor-not-allowed"
                          >
                            指定
                          </button>
                        </div>
                      )}
                    </LedgerMoreSection>
                    <LedgerMoreSection title="固定決済">
                      {t.transferToAccountId || t.chargeGroupId ? (
                        // チャージは資金の移動なので毎月の支払い項目にはしない
                        <span className="text-xs text-slate-400">対象外</span>
                      ) : registered ? (
                        <div className="flex flex-col gap-1">
                          <span className="text-xs bg-indigo-50 text-indigo-600 px-1.5 py-0.5 rounded whitespace-nowrap w-fit">
                            登録済み
                          </span>
                          {differsFromTxn(registered, t) && (
                            <>
                              <span className="text-[10px] text-slate-400 whitespace-nowrap">
                                毎月{registered.day}日 · {yen(Number(registered.amount))}
                              </span>
                              <button
                                onClick={() => rewriteRecurringFromTxn(registered, t)}
                                className="text-xs text-amber-600 hover:text-amber-700 text-left whitespace-nowrap"
                              >
                                この明細で書き換える
                              </button>
                            </>
                          )}
                          <button
                            onClick={() => deleteRecurring(registered)}
                            className="text-xs text-slate-400 hover:text-red-600 text-left whitespace-nowrap"
                          >
                            解除
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => registerRecurringFromTxn(t)}
                          className="text-xs text-indigo-600 hover:text-indigo-700 text-left"
                        >
                          登録する
                        </button>
                      )}
                    </LedgerMoreSection>
                    <button
                      onClick={() => deleteTxn(t)}
                      className="text-xs text-slate-400 hover:text-red-500 text-left"
                    >
                      この明細を削除
                    </button>
                  </>
                ),
              };
            })}
          />
        </>
      )}

      {/* ── カレンダータブ ────────────────────────────────────── */}
      {view === "calendar" && (
        <SectionLead className="-mt-2 mb-4">{CARD_HELP.calendar}</SectionLead>
      )}
      {view === "calendar" && (
        <div className="flex flex-col lg:flex-row gap-4 items-start">
          {/* カレンダー（components/MonthCalendar.tsx） */}
          <MonthCalendar
            year={viewYear}
            month={viewMonth}
            onMove={(d) => (d < 0 ? prevMonth() : nextMonth())}
            loading={!txns}
            selectedDay={selectedDay}
            onSelectDay={setSelectedDay}
            renderDay={(day) => {
              const dayEntries = byDay.get(day) ?? [];
              return (
                <DayAmounts
                  income={dayEntries.filter((t) => t.amount < 0).reduce((s, t) => s - t.amount, 0)}
                  expense={dayEntries.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0)}
                  kind="card"
                />
              );
            }}
          />

          {/* サイドパネル */}
          <div className="w-full lg:w-80 shrink-0 flex flex-col gap-3">
            {selectedDay ? (
              <>
                <div className="card py-2 px-4">
                  <p className="text-sm font-semibold text-slate-800">
                    {viewYear}年{viewMonth}月{selectedDay}日
                  </p>
                  <p className="text-xs text-slate-400 mt-0.5">{selectedEntries.length} 件の明細</p>
                </div>

                {selectedEntries.length > 0 && (
                  <div className="card p-0 overflow-hidden">
                    <ul className="divide-y divide-slate-100">
                      {selectedEntries.map((t) => (
                        <li key={t.id} className="flex items-start gap-2 px-3 py-2.5">
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-medium text-slate-800 truncate">
                              {t.description}
                            </p>
                            {/* すべてのカードを表示しているときは、明細のカード名を添える */}
                            {(accountId === null || t.categoryAccount) && (
                              <p className="text-[10px] text-slate-400 mt-0.5 truncate">
                                {accountId === null && accountNameById(t.accountId)}
                                {accountId === null && t.categoryAccount && " ・ "}
                                {t.categoryAccount &&
                                  `${t.categoryAccount.code} ${t.categoryAccount.name}`}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <DirectedAmount
                              kind="card"
                              amount={t.amount}
                              className="text-xs font-semibold"
                            />
                            <button
                              onClick={() => deleteTxn(t)}
                              className="text-slate-300 hover:text-red-400 text-xs"
                              title="削除"
                            >
                              ✕
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="card">
                  <h3 className="text-xs font-semibold text-slate-600 mb-3">支払いを追加</h3>
                  <form onSubmit={submitCalManual} className="flex flex-col gap-2.5">
                    <div className="flex rounded-lg overflow-hidden border border-slate-200 text-xs">
                      {(["charge", "refund"] as const).map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => setCalForm((f) => ({ ...f, type: d, category: "" }))}
                          className={`flex-1 py-1.5 font-medium transition-colors ${
                            calForm.type === d
                              ? d === "charge"
                                ? "bg-rose-500 text-white"
                                : "bg-emerald-500 text-white"
                              : "bg-white text-slate-500 hover:bg-slate-50"
                          }`}
                        >
                          {d === "charge" ? "利用" : "返金"}
                        </button>
                      ))}
                    </div>
                    {/* すべてのカードを表示しているときは、登録するカードを選ぶ */}
                    {accountId === null && (
                      <div className="flex flex-col gap-1">
                        <label className="text-[10px] text-slate-500">カード・電子マネー</label>
                        <select
                          required
                          value={calForm.accountId}
                          onChange={(e) => setCalForm((f) => ({ ...f, accountId: e.target.value }))}
                          className="input-field text-xs"
                        >
                          <option value="">選択してください</option>
                          {accounts?.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}（{ACCOUNT_TYPE_LABEL[a.type]}）
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] text-slate-500">摘要（利用先）</label>
                      <input
                        type="text"
                        required
                        placeholder={isEMoney ? "例: セブン-イレブン（Suica）" : "例: AMAZON.CO.JP"}
                        value={calForm.description}
                        onChange={(e) => setCalForm((f) => ({ ...f, description: e.target.value }))}
                        className="input-field text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-[10px] text-slate-500">金額（円）</label>
                      <input
                        type="number"
                        required
                        min={1}
                        placeholder="例: 5000"
                        value={calForm.amount}
                        onChange={(e) => setCalForm((f) => ({ ...f, amount: e.target.value }))}
                        className="input-field text-xs"
                      />
                    </div>
                    {/* 利用は支出の科目、返金は支出の科目のマイナスとして実績に入る */}
                    <EntryCategoryField
                      value={calForm.category}
                      onChange={(category) => setCalForm((f) => ({ ...f, category }))}
                      direction="expense"
                    />
                    <button
                      type="submit"
                      disabled={calSaving || calAccountId === null}
                      className="btn-primary text-xs mt-1"
                    >
                      {calSaving ? "登録中..." : "登録"}
                    </button>
                  </form>
                </div>
              </>
            ) : (
              <div className="card text-center py-8">
                <p className="text-sm text-slate-400">
                  カレンダーの日付をクリックして
                  <br />
                  支払いを入力してください
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* チャージ指定時の紐付けモーダル（チャージ先の履歴から対になる明細を選ぶ） */}
      {chargeLink && (
        <ChargeLinkModal
          source={{
            date: chargeLink.txn.date,
            description: chargeLink.txn.description,
            amount: chargeLink.txn.amount,
          }}
          target={{ id: chargeLink.target.id, name: chargeLink.target.name }}
          onCancel={() => setChargeLink(null)}
          onConfirm={(pairTxnId) => {
            setTxnTransfer(chargeLink.txn.id, chargeLink.target.id, pairTxnId);
            setChargeLink(null);
          }}
        />
      )}
    </>
  );
}
