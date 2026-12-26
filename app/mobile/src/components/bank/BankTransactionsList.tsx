// 銀行管理の「一覧」（web 版 BankTransactionsPanel の list ビューと同じ機能）。
//   入出金の手動登録はカレンダータブ（components/bank/BankTransactionsCalendar）で行う。
//   表示は画面上部の「表示する銀行」で選んだ口座。null はすべての口座の明細を日付順にまとめる。
//   - 科目の紐付け（付けた明細がそのまま実績。振替・チャージの明細は対象外）
//   - チャージ先（デビット / プリペイド / 電子マネー）の指定・解除
//   - 明細から固定入出金（毎月の資金移動ルール）を登録・書き換え
//   - 振替の紐付け解除・明細の削除
// 列が多いので、科目は行に並べ、残りの操作は行の「操作」シートにまとめる。
// 明細はサーバーで 30 件ずつ読み、状態・科目・事業利用で絞り込める（LedgerHistory.tsx）。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import {
  deleteBankTransaction,
  deleteTransfer,
  fetchLinkedAccounts,
  fetchTransfers,
  patchTransfer,
  postTransfer,
  setBankTransactionCharge,
  unlinkBankTransfer,
  type Account,
  type BankAccount,
  type BankTransaction,
  type LinkedAccount,
  type Transfer,
  type ViewMode,
} from "../../api";
import { yen } from "../../format";
import { TRANSFER_CHANNEL_LABELS } from "../../shared/labels";
import { isChargeableType } from "../../shared/linked-account-type";
import { ChargeLinkSheet } from "../ChargeLinkSheet";
import { Button, Field, Notice, Pills, SelectField, SheetModal, TermList } from "../ui";
import { BANK_HELP, BANK_TERMS } from "../../shared/help-texts";
import { useLedgerHistory } from "../LedgerHistory";
import {
  ChargedTo,
  chargeMessage,
  ChargeTargetPicker,
  differsFromTxn,
  DismissibleNotice,
  normalizeLabel,
  RegisteredMonthly,
  TxnCategoryPicker,
  TxnRows,
  txnStyles,
  txnSubtitle,
  useTxnRunner,
} from "../TxnParts";

type Props = {
  accounts: BankAccount[];
  /** 「表示する銀行」で選んだ口座。null はすべての口座 */
  accountId: number | null;
  categoryAccounts: Account[];
  viewMode: ViewMode;
  /** 残高が変わる操作（登録・削除・振替解除）の後に呼ぶ */
  onBalanceChanged: () => void;
};

export function BankTransactionsList({
  accounts,
  accountId,
  categoryAccounts,
  viewMode,
  onBalanceChanged,
}: Props) {
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [cards, setCards] = useState<LinkedAccount[]>([]);
  // 明細（30 件ずつ。null の口座はすべての銀行）
  const history = useLedgerHistory<BankTransaction>({
    kind: "BANK",
    accountId,
    viewMode,
    accounts: categoryAccounts,
  });
  const [picking, setPicking] = useState<BankTransaction | null>(null);
  const [actions, setActions] = useState<BankTransaction | null>(null);
  const [chargeLink, setChargeLink] = useState<{
    txn: BankTransaction;
    target: LinkedAccount;
  } | null>(null);

  const { msg, setMsg, run } = useTxnRunner(
    () => Promise.all([load(), history.reload()]),
    onBalanceChanged,
  );

  // 固定入出金とチャージ先の候補（明細は history で読む）
  const load = useCallback(async () => {
    try {
      const [tr, c] = await Promise.all([fetchTransfers(), fetchLinkedAccounts()]);
      setTransfers(tr);
      setCards(c);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "明細の取得に失敗しました");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const chargeTargets = useMemo(() => cards.filter((c) => isChargeableType(c.type)), [cards]);

  // 明細の口座の固定入出金。「毎月◯日・同額・同じ摘要」の完全一致に加えて、
  // 摘要が一致するだけでも登録済みとみなす（金額改定・日付変更されたケース。web 版と同じ）
  const matchedTransfer = (t: BankTransaction): Transfer | null => {
    const accountTransfers = transfers.filter(
      (tr) => tr.fromAccountId === t.accountId || tr.toAccountId === t.accountId,
    );
    const day = new Date(t.date).getDate();
    const amount = Math.round(Math.abs(t.amount));
    const label = normalizeLabel(t.description);
    return (
      accountTransfers.find(
        (tr) =>
          tr.day === day &&
          Math.round(tr.amount) === amount &&
          normalizeLabel(tr.label ?? "") === label,
      ) ??
      accountTransfers.find((tr) => label !== "" && normalizeLabel(tr.label ?? "") === label) ??
      null
    );
  };
  // 毎月の入出金（資金移動ルール）の登録をやめる。明細はそのまま残る
  function unregister(tr: Transfer) {
    run(async () => {
      await deleteTransfer(tr.id);
      return "毎月の入出金の登録を解除しました。";
    });
  }

  function unlink(t: BankTransaction) {
    Alert.alert(
      "振替の紐付けを解除",
      "明細は両方とも残るため口座残高は変わりませんが、以後それぞれ科目を付けられるようになります（付けた明細が実績になります）。",
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "解除",
          onPress: () =>
            run(async () => {
              await unlinkBankTransfer(t.transferGroupId!);
              return "振替の紐付けを解除しました。";
            }, true),
        },
      ],
    );
  }

  function setCharge(
    t: BankTransaction,
    chargeToAccountId: number | null,
    pairTxnId: number | null = null,
  ) {
    run(async () => {
      await setBankTransactionCharge(t.id, chargeToAccountId, pairTxnId);
      return chargeMessage(chargeToAccountId, pairTxnId);
    });
  }

  function registerRecurring(t: BankTransaction, channel: string, cardId: number | null) {
    const isOut = t.amount < 0;
    const day = new Date(t.date).getDate();
    run(async () => {
      await postTransfer({
        fromAccountId: isOut ? t.accountId : null,
        toAccountId: isOut ? null : t.accountId,
        label: t.description,
        channel,
        day,
        amount: Math.abs(t.amount),
        linkedAccountId: channel === "CARD_PAYMENT" ? cardId : null,
      });
      return `毎月${day}日の${TRANSFER_CHANNEL_LABELS[channel] ?? channel}として登録しました。スケジュールにも表示されます。`;
    });
  }

  function rewriteRecurring(tr: Transfer, t: BankTransaction) {
    const day = new Date(t.date).getDate();
    const amount = Math.round(Math.abs(t.amount));
    Alert.alert(
      "固定入出金を書き換え",
      `「${tr.label ?? "（ラベルなし）"}」は毎月${tr.day}日・${yen(tr.amount)}で登録済みです。` +
        `この明細の内容（毎月${day}日・${yen(amount)}）で書き換えますか？`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "書き換える",
          onPress: () =>
            run(async () => {
              await patchTransfer(tr.id, { day, amount, label: t.description });
              return `毎月${day}日・${yen(amount)}に書き換えました。スケジュールと資金移動にも反映されます。`;
            }),
        },
      ],
    );
  }

  function remove(t: BankTransaction) {
    Alert.alert(
      "明細を削除",
      t.transferGroupId
        ? "振替の明細です。削除すると相手口座の明細も一緒に削除されます。"
        : `「${t.description}」を削除します。よろしいですか？`,
      [
        { text: "キャンセル", style: "cancel" },
        {
          text: "削除",
          style: "destructive",
          onPress: () => {
            setActions(null);
            run(() => deleteBankTransaction(t.accountId, t.id), true);
          },
        },
      ],
    );
  }

  return (
    <View>
      {accounts.length === 0 && (
        <Notice tone="warn">
          口座が登録されていません。入出金を記録するには、先に銀行の画面の「銀行口座」から口座を登録してください。
        </Notice>
      )}
      <DismissibleNotice msg={msg} onClose={() => setMsg(null)} />

      <Notice>{BANK_HELP.list}</Notice>
      <TermList terms={BANK_TERMS} label="科目・チャージ・固定入出金の説明" />

      <TxnRows
        source="bank"
        history={history}
        categoryAccounts={categoryAccounts}
        viewMode={viewMode}
        accountName={(id) => accounts.find((a) => a.id === id)?.name ?? ""}
        movement={(t) =>
          t.transferGroupId ? (
            <>
              <Text style={txnStyles.badge}>振替</Text>
              <TouchableOpacity onPress={() => unlink(t)}>
                <Text style={txnStyles.subLink}>解除</Text>
              </TouchableOpacity>
            </>
          ) : t.chargeToAccountId ? (
            <Text style={txnStyles.badge}>チャージ（{t.chargeToAccount?.name ?? "指定済み"}）</Text>
          ) : null
        }
        onPick={setPicking}
        onActions={setActions}
      />

      <TxnCategoryPicker
        source="bank"
        txn={picking}
        accounts={categoryAccounts}
        run={run}
        onClose={() => setPicking(null)}
      />

      {actions && (
        <TxnActionsSheet
          txn={actions}
          registered={matchedTransfer(actions)}
          chargeTargets={chargeTargets}
          cards={cards}
          onClose={() => setActions(null)}
          onCharge={(target) => {
            setChargeLink({ txn: actions, target });
            setActions(null);
          }}
          onUncharge={() => {
            setCharge(actions, null);
            setActions(null);
          }}
          onRegister={(channel, cardId) => {
            registerRecurring(actions, channel, cardId);
            setActions(null);
          }}
          onRewrite={(tr) => {
            rewriteRecurring(tr, actions);
            setActions(null);
          }}
          onUnregister={(tr) => {
            unregister(tr);
            setActions(null);
          }}
          onDelete={() => remove(actions)}
        />
      )}

      <ChargeLinkSheet
        source={chargeLink?.txn ?? null}
        target={chargeLink?.target ?? null}
        onCancel={() => setChargeLink(null)}
        onConfirm={(pairTxnId) => {
          if (chargeLink) setCharge(chargeLink.txn, chargeLink.target.id, pairTxnId);
          setChargeLink(null);
        }}
      />
    </View>
  );
}

// 明細 1 件の「操作」シート（チャージ先・固定入出金・削除）
function TxnActionsSheet({
  txn,
  registered,
  chargeTargets,
  cards,
  onClose,
  onCharge,
  onUncharge,
  onRegister,
  onRewrite,
  onUnregister,
  onDelete,
}: {
  txn: BankTransaction;
  registered: Transfer | null;
  chargeTargets: LinkedAccount[];
  cards: LinkedAccount[];
  onClose: () => void;
  onCharge: (target: LinkedAccount) => void;
  onUncharge: () => void;
  onRegister: (channel: string, cardId: number | null) => void;
  onRewrite: (tr: Transfer) => void;
  /** 毎月の入出金の登録をやめる（明細はそのまま残る） */
  onUnregister: (tr: Transfer) => void;
  onDelete: () => void;
}) {
  const [channel, setChannel] = useState(txn.amount < 0 ? "AUTO_DEBIT" : "INCOME");
  const [cardId, setCardId] = useState<number | null>(null);
  const excluded = txn.transferGroupId !== null || txn.chargeToAccountId !== null;

  return (
    <SheetModal visible title="明細の操作" subtitle={txnSubtitle("bank", txn)} onClose={onClose}>
      <Text style={txnStyles.sheetSection}>チャージ先</Text>
      {txn.transferGroupId && <Text style={s.help}>{BANK_HELP.transferBadge}</Text>}
      {txn.chargeToAccountId ? (
        <ChargedTo
          name={txn.chargeToAccount?.name}
          paired={txn.chargeGroupId !== null}
          onUncharge={onUncharge}
        />
      ) : txn.transferGroupId ? (
        // 振替として紐付け済みの明細は先にそちらを外す必要がある
        <Text style={txnStyles.muted}>対象外（振替の明細）</Text>
      ) : txn.amount >= 0 ? (
        <Text style={txnStyles.muted}>チャージは口座からの出金のみ指定できます</Text>
      ) : chargeTargets.length === 0 ? (
        <Text style={txnStyles.muted}>
          チャージ先未登録（カード・電子マネー管理で登録すると選べます）
        </Text>
      ) : (
        <ChargeTargetPicker targets={chargeTargets} onCharge={onCharge} />
      )}

      <Text style={txnStyles.sheetSection}>固定入出金</Text>
      {excluded ? (
        // 振替は毎月の固定入出金として登録しない（登録するなら資金移動ルール側で「銀行振込」＋相手口座を指定する）
        <Text style={txnStyles.muted}>対象外</Text>
      ) : registered ? (
        <RegisteredMonthly
          registered={registered}
          differs={differsFromTxn(registered, txn)}
          unregisterVariant="secondary"
          onUnregister={() => onUnregister(registered)}
          onRewrite={() => onRewrite(registered)}
        />
      ) : (
        <>
          <Field label="種別">
            <Pills
              scroll={false}
              options={Object.entries(TRANSFER_CHANNEL_LABELS).map(([value, label]) => ({
                value,
                label,
              }))}
              value={channel}
              onChange={setChannel}
            />
          </Field>
          {channel === "CARD_PAYMENT" && (
            <SelectField
              label="カード"
              value={cardId}
              placeholder="カード未紐付け"
              options={cards.map((c) => ({ value: c.id, label: c.name }))}
              onChange={setCardId}
            />
          )}
          <Button small label="登録する" onPress={() => onRegister(channel, cardId)} />
        </>
      )}

      <Text style={txnStyles.sheetSection}>削除</Text>
      <Button small variant="danger" label="この明細を削除" onPress={onDelete} />
    </SheetModal>
  );
}

const s = StyleSheet.create({
  help: { fontSize: 11, color: "#475569", lineHeight: 17, marginBottom: 6 },
});
