// 銀行管理とカード・電子マネー管理の「明細一覧」で共通の部品。
// 1 行の形・科目の選択・チャージ先の選択・固定入出金（固定決済）の表示をそろえる
import { useState, type ReactNode } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import {
  categorizeTransaction,
  type Account,
  type BankTransaction,
  type CardTransaction,
  type LinkedAccount,
  type ViewMode,
} from "../api";
import { displayName } from "../shared/display-name";
import { fmtDate, yen, yenAbs } from "../format";
import { flowLabel, flowSide } from "../shared/amount-direction";
import { TXN_SOURCE_LABEL as SOURCE_LABELS } from "../shared/labels";
import { LINKED_ACCOUNT_TYPE_LABELS } from "../shared/linked-account-type";
import { BusinessTag } from "./BusinessUseControls";
import { CategoryPickerModal } from "./CategoryPickerModal";
import type { LedgerHistory } from "./LedgerHistory";
import { LedgerBadge, LedgerRow } from "./LedgerRow";
import { shopChargeLabel } from "./shopCharge";
import { Button, EmptyText, Notice, SelectField } from "./ui";
import { screenStyles } from "./styles";

type Txn = BankTransaction | CardTransaction;
type Source = "bank" | "card";
type Run = (action: () => Promise<string | void>, changed?: boolean) => Promise<void>;

export const normalizeLabel = (label: string) => label.trim().toLowerCase();

/** 毎月の登録（日・金額）が、この明細の内容と違うか */
export const differsFromTxn = (registered: { day: number; amount: number }, t: Txn) =>
  registered.day !== new Date(t.date).getDate() ||
  Math.round(registered.amount) !== Math.round(Math.abs(t.amount));

/** チャージ先を指定・解除したあとの知らせ */
export const chargeMessage = (to: number | null, pairTxnId: number | null) =>
  to === null
    ? "チャージの指定を解除しました。科目を付けられるようになります。"
    : pairTxnId !== null
      ? "チャージ先の明細と紐付けました。両方とも収入・支出には計上されません。"
      : "チャージ（資金移動）に指定しました。収入・支出には計上されません。";

/** 操作を動かして結果を知らせ、明細を読み直す。changed は、残高やフロー図が変わる操作 */
export function useTxnRunner(reload: () => Promise<unknown>, onChanged: () => void) {
  const [msg, setMsg] = useState<string | null>(null);
  const run: Run = async (action, changed = false) => {
    try {
      const text = await action();
      if (text) setMsg(text);
      await reload();
      if (changed) onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "処理に失敗しました");
    }
  };
  return { msg, setMsg, run };
}

/** 操作の結果の知らせ。押すと消える */
export function DismissibleNotice({ msg, onClose }: { msg: string | null; onClose: () => void }) {
  if (!msg) return null;
  return (
    <TouchableOpacity onPress={onClose}>
      <Notice>{msg}　✕</Notice>
    </TouchableOpacity>
  );
}

/** 明細の行（件数と絞り込み・空の表示・ページ送りを含む） */
export function TxnRows<T extends Txn>({
  source,
  history,
  categoryAccounts,
  viewMode,
  accountName,
  movement,
  onPick,
  onActions,
}: {
  source: Source;
  history: LedgerHistory<T>;
  categoryAccounts: Account[];
  viewMode: ViewMode;
  accountName: (id: number) => string;
  /** 資金の移動（振替・チャージ）の明細で、科目の代わりに出すもの。収支の明細は null */
  movement: (t: T) => ReactNode | null;
  onPick: (t: T) => void;
  onActions: (t: T) => void;
}) {
  const categoryLabel = (t: T) => {
    if (!t.categoryAccount) return "科目を選択";
    const a = categoryAccounts.find((x) => x.id === t.categoryAccount!.id);
    return `${t.categoryAccount.code} ${a ? displayName(a, viewMode) : t.categoryAccount.name}`;
  };

  return (
    <>
      {/* 件数と絞り込み（実績の履歴の共通の形。銀行・カード・手動で同じ位置） */}
      {history.toolbar}
      {history.error && <Notice tone="error">{history.error}</Notice>}
      {history.rows.length === 0 ? (
        <EmptyText>
          {history.loading
            ? "読み込み中…"
            : history.filtered
              ? "この条件に一致する明細はありません"
              : "明細がありません"}
        </EmptyText>
      ) : (
        history.rows.map((t) => {
          const moved = movement(t);
          return (
            <LedgerRow
              key={t.id}
              date={fmtDate(t.date)}
              account={accountName(t.accountId)}
              description={t.description}
              amount={yenAbs(t.amount)}
              // 銀行は入金＝正、カードは利用（支出）＝正
              tone={flowSide(source, t.amount)}
              directionLabel={flowLabel(source, t.amount)}
              category={
                t.shopCharge ? (
                  // 明細分けに紐付いた明細は、商品ごとの行が実績になる（商品の科目は履歴の出どころ「明細分け」で付ける）
                  <Text style={txnStyles.badge}>{shopChargeLabel(t.shopCharge)}</Text>
                ) : (
                  (moved ?? (
                    <TouchableOpacity
                      style={[s.chip, t.categoryAccount && s.chipSet]}
                      onPress={() => onPick(t)}
                    >
                      <Text
                        style={[s.chipText, t.categoryAccount && s.chipTextSet]}
                        numberOfLines={1}
                      >
                        {categoryLabel(t)}
                      </Text>
                    </TouchableOpacity>
                  ))
                )
              }
              status={
                <>
                  <LedgerBadge>{SOURCE_LABELS[t.source] ?? t.source}</LedgerBadge>
                  {t.shopCharge ? (
                    <LedgerBadge tone={t.shopCharge.uncategorizedCount > 0 ? "amber" : "emerald"}>
                      明細分け
                    </LedgerBadge>
                  ) : moved ? (
                    <LedgerBadge>実績対象外</LedgerBadge>
                  ) : t.categoryAccountId !== null ? (
                    <LedgerBadge tone="emerald">実績</LedgerBadge>
                  ) : (
                    <LedgerBadge tone="amber">未割り当て</LedgerBadge>
                  )}
                  <BusinessTag businessUse={t.businessUse} businessRatio={t.businessRatio} />
                </>
              }
              actions={
                <TouchableOpacity onPress={() => onActions(t)}>
                  <Text style={screenStyles.link}>操作 ▾</Text>
                </TouchableOpacity>
              }
            />
          );
        })
      )}
      {history.pager}
    </>
  );
}

/** 明細に付ける科目を選ぶ。同じ摘要の未割り当ての明細にも、同じ科目が付く */
export function TxnCategoryPicker({
  source,
  txn,
  accounts,
  run,
  onClose,
}: {
  source: Source;
  txn: Txn | null;
  accounts: Account[];
  run: Run;
  onClose: () => void;
}) {
  return (
    <CategoryPickerModal
      visible={txn !== null}
      accounts={accounts}
      description={txn?.description}
      currentId={txn?.categoryAccountId ?? null}
      onSelect={(id) => {
        onClose();
        if (txn)
          run(async () => {
            const { updatedSiblingCount: n } = await categorizeTransaction(source, txn.id, id);
            return n > 0
              ? `同じ摘要の未割り当ての明細 ${n} 件にも同じ科目を付けました。`
              : undefined;
          });
      }}
      onClose={onClose}
    />
  );
}

/** 「操作」シートの見出しの下に出す、明細の要約 */
export const txnSubtitle = (source: Source, t: Txn) =>
  `${fmtDate(t.date)} ${t.description} ${flowLabel(source, t.amount)} ${yenAbs(t.amount)}`;

/** 「操作」シート: 指定済みのチャージ先と、その解除 */
export function ChargedTo({
  name,
  paired,
  onUncharge,
}: {
  name: string | undefined;
  /** チャージ先の明細と対になっているか */
  paired: boolean;
  onUncharge: () => void;
}) {
  return (
    <View style={txnStyles.sheetRow}>
      <Text style={txnStyles.sheetText}>
        {name ?? "指定済み"}（{paired ? "履歴と紐付け済み" : "履歴と未紐付け"}）
      </Text>
      <Button small variant="danger" label="解除" onPress={onUncharge} />
    </View>
  );
}

/** 「操作」シート: チャージ先を選んで指定する */
export function ChargeTargetPicker({
  targets,
  onCharge,
}: {
  targets: LinkedAccount[];
  onCharge: (target: LinkedAccount) => void;
}) {
  const [target, setTarget] = useState<number | null>(null);
  return (
    <>
      <SelectField
        label="チャージ先を選ぶ"
        value={target}
        options={targets.map((a) => ({
          value: a.id,
          label: `${a.name}（${LINKED_ACCOUNT_TYPE_LABELS[a.type] ?? a.type}）`,
        }))}
        onChange={setTarget}
      />
      <Button
        small
        label="指定"
        disabled={target === null}
        onPress={() => {
          const t = targets.find((a) => a.id === target);
          if (t) onCharge(t);
        }}
      />
    </>
  );
}

/** 「操作」シート: 毎月の登録がある明細の、解除と書き換え */
export function RegisteredMonthly({
  registered,
  differs,
  unregisterVariant,
  onUnregister,
  onRewrite,
}: {
  registered: { day: number; amount: number };
  /** 登録の内容がこの明細と違うか（違えば書き換えを出す） */
  differs: boolean;
  unregisterVariant: "secondary" | "danger";
  onUnregister: () => void;
  onRewrite: () => void;
}) {
  return (
    <>
      <View style={txnStyles.sheetRow}>
        <Text style={txnStyles.sheetText}>登録済み</Text>
        <Button small variant={unregisterVariant} label="解除" onPress={onUnregister} />
      </View>
      {differs && (
        <View style={txnStyles.sheetRow}>
          <Text style={txnStyles.muted}>
            毎月{registered.day}日 · {yen(registered.amount)}
          </Text>
          <Button small variant="secondary" label="この明細で書き換える" onPress={onRewrite} />
        </View>
      )}
    </>
  );
}

/** 銀行とカードの一覧でも使う見た目 */
export const txnStyles = StyleSheet.create({
  badge: {
    fontSize: 10,
    color: "#0369a1",
    backgroundColor: "#e0f2fe",
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
    overflow: "hidden",
  },
  subLink: { fontSize: 11, color: "#94a3b8" },
  muted: { fontSize: 11, color: "#94a3b8" },
  sheetSection: {
    fontSize: 12,
    fontWeight: "700",
    color: "#475569",
    marginTop: 14,
    marginBottom: 6,
  },
  sheetRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginBottom: 6,
  },
  sheetText: { fontSize: 13, color: "#334155", flex: 1 },
});

const s = StyleSheet.create({
  chip: {
    maxWidth: 190,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    backgroundColor: "#f8fafc",
  },
  chipSet: { borderColor: "#c7d2fe", backgroundColor: "#eef2ff" },
  chipText: { fontSize: 11, color: "#94a3b8" },
  chipTextSet: { color: "#4338ca" },
});
