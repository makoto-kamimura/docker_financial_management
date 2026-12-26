// カード・電子マネー管理の「明細一覧」（web 版 /card-transactions の明細一覧タブと同じ機能）。
// account が null なら、すべてのカード・電子マネーの明細を日付順にまとめ、カード名を添える。
//   - 利用明細の手動登録（利用 / 返金）
//   - 取込時に自動でチャージ扱いにするルールの確認・削除
//   - 全件 / 未割り当て / 実績 の絞り込み
//   - 科目の紐付け（付けた明細がそのまま実績。チャージ・チャージ入金は対象外）
//   - チャージ先の指定・解除、固定決済（毎月このカードで決済される支払い）の登録・書き換え・解除、削除
import { useCallback, useEffect, useState } from "react";
import { Alert, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import {
  deleteCardRecurringPayment,
  deleteCardTransaction,
  deleteCardTransferRule,
  fetchCardRecurringPayments,
  fetchCardTransferRules,
  patchCardRecurringPayment,
  postCardRecurringPayment,
  postCardTransaction,
  setCardTransactionCharge,
  type Account,
  type CardRecurringPayment,
  type CardTransaction,
  type CardTransferRule,
  type LinkedAccount,
  type ViewMode,
} from "../../api";
import { digitsOnly, yen } from "../../format";
import { isChargeableType } from "../../shared/linked-account-type";
import { ChargeLinkSheet } from "../ChargeLinkSheet";
import {
  Button,
  Card,
  Field,
  Input,
  Notice,
  Pills,
  SectionTitle,
  SelectField,
  SheetModal,
  TermList,
} from "../ui";
import { CARD_HELP, CARD_TERMS } from "../../shared/help-texts";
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
import { screenStyles } from "../styles";

// チャージ元・チャージ入金は資金の移動なので収支・実績・固定決済の対象外
const isMovement = (t: CardTransaction) =>
  t.transferToAccountId !== null || t.chargeGroupId !== null;

type Props = {
  /** 表示するカード。null はすべてのカード・電子マネー */
  account: LinkedAccount | null;
  accounts: LinkedAccount[];
  categoryAccounts: Account[];
  viewMode: ViewMode;
  /** チャージ・固定決済を変えたとき（サマリのフロー図の元データ）に呼ぶ */
  onFlowChanged: () => void;
};

export function CardTransactionsList({
  account,
  accounts,
  categoryAccounts,
  viewMode,
  onFlowChanged,
}: Props) {
  const accountId = account?.id ?? null;
  // 明細（30 件ずつ。状態・科目・事業利用で絞り込める）
  const history = useLedgerHistory<CardTransaction>({
    kind: "CARD",
    accountId,
    viewMode,
    accounts: categoryAccounts,
  });
  const [recurring, setRecurring] = useState<CardRecurringPayment[]>([]);
  const [rules, setRules] = useState<CardTransferRule[]>([]);
  const [manual, setManual] = useState({
    date: new Date().toISOString().slice(0, 10),
    description: "",
    amount: "",
    type: "charge" as "charge" | "refund",
  });
  // 手動登録するカード。すべてのカードを表示しているときは選ぶ（既定は最初のカード）
  const [manualCardId, setManualCardId] = useState<number | null>(null);
  const manualCard = account ?? accounts.find((a) => a.id === manualCardId) ?? accounts[0] ?? null;
  const isEMoney = manualCard?.type === "E_MONEY";
  const [picking, setPicking] = useState<CardTransaction | null>(null);
  const [actions, setActions] = useState<CardTransaction | null>(null);
  const [chargeLink, setChargeLink] = useState<{
    txn: CardTransaction;
    target: LinkedAccount;
  } | null>(null);

  const { msg, setMsg, run } = useTxnRunner(
    () => Promise.all([load(), history.reload()]),
    onFlowChanged,
  );

  // 固定決済とチャージ先のルール（明細は history で読む）
  const load = useCallback(async () => {
    try {
      const [r, rl] = await Promise.all([
        fetchCardRecurringPayments(accountId),
        fetchCardTransferRules(accountId),
      ]);
      setRecurring(r);
      setRules(rl);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "明細の取得に失敗しました");
    }
  }, [accountId]);

  useEffect(() => {
    load();
  }, [load]);

  // チャージ先に選べるのは残高を持つ決済手段（デビット・プリペイド・電子マネー）で、
  // 明細のカード自身は除く
  const chargeTargetsFor = (t: CardTransaction) =>
    accounts.filter((a) => a.id !== t.accountId && isChargeableType(a.type));
  const accountName = (id: number) => accounts.find((a) => a.id === id)?.name ?? "";
  // 同じカードに摘要が一致する固定決済があれば「登録済み」として扱う（銀行管理の明細一覧と同じ判定）
  const matchedRecurring = (t: CardTransaction) =>
    recurring.find(
      (r) =>
        r.accountId === t.accountId &&
        normalizeLabel(r.label) !== "" &&
        normalizeLabel(r.label) === normalizeLabel(t.description),
    ) ?? null;

  function submitManual() {
    const raw = Number(manual.amount);
    if (!manual.description.trim() || !(raw > 0))
      return setMsg("摘要と金額（1 円以上）を入力してください。");
    if (!manualCard) return;
    run(async () => {
      await postCardTransaction(manualCard.id, {
        date: manual.date,
        description: manual.description.trim(),
        // card_transactions は +利用（支出） / -返金
        amount: manual.type === "charge" ? Math.abs(raw) : -Math.abs(raw),
      });
      setManual((m) => ({ ...m, description: "", amount: "" }));
      return "登録しました";
    });
  }

  function setCharge(t: CardTransaction, to: number | null, pairTxnId: number | null = null) {
    run(async () => {
      await setCardTransactionCharge(t.id, to, pairTxnId);
      return chargeMessage(to, pairTxnId);
    }, true);
  }

  function confirm(title: string, message: string, onOk: () => void, destructive = false) {
    Alert.alert(title, message, [
      { text: "キャンセル", style: "cancel" },
      { text: "OK", style: destructive ? "destructive" : "default", onPress: onOk },
    ]);
  }

  return (
    <View>
      <DismissibleNotice msg={msg} onClose={() => setMsg(null)} />

      <Card>
        <SectionTitle
          note={
            isEMoney
              ? "電子マネーの利用履歴（支払い・返金）を登録します。チャージ（入金）は支出ではないため、チャージ元の明細のチャージ先で指定してください（銀行から入れた場合は銀行管理の明細一覧です）。"
              : "カードの利用履歴（利用・返金）を登録します。他のカード・電子マネーへのチャージは、その明細のチャージ先で指定してください。"
          }
        >
          利用明細を手動登録
        </SectionTitle>
        {account === null && (
          <SelectField
            label="カード・電子マネー"
            value={manualCard?.id ?? null}
            options={accounts.map((a) => ({ value: a.id, label: a.name }))}
            onChange={setManualCardId}
          />
        )}
        <Pills
          scroll={false}
          options={[
            { value: "charge" as const, label: "利用" },
            { value: "refund" as const, label: "返金" },
          ]}
          value={manual.type}
          onChange={(type) => setManual((m) => ({ ...m, type }))}
        />
        <Field label="利用日（YYYY-MM-DD）">
          <Input value={manual.date} onChangeText={(date) => setManual((m) => ({ ...m, date }))} />
        </Field>
        <Field label="摘要（利用先）">
          <Input
            value={manual.description}
            placeholder={isEMoney ? "例: セブン-イレブン（Suica）" : "例: AMAZON.CO.JP"}
            onChangeText={(description) => setManual((m) => ({ ...m, description }))}
          />
        </Field>
        <Field label="金額（円）">
          <Input
            keyboardType="number-pad"
            value={manual.amount}
            placeholder="例: 5000"
            onChangeText={(t) => setManual((m) => ({ ...m, amount: digitsOnly(t) }))}
          />
        </Field>
        <Button label="登録する" onPress={submitManual} />
      </Card>

      {rules.length > 0 && (
        <Card>
          <SectionTitle
            note={
              "摘要が一致する明細を CSV 取込時に自動でチャージ扱いにします。削除しても、指定済みの明細はそのまま残ります。" +
              "個別の指定は明細の「操作」から行います。"
            }
          >
            取込時に自動でチャージ扱いにするルール
          </SectionTitle>
          {rules.map((r) => (
            <View key={r.id} style={s.ruleRow}>
              <Text style={s.ruleText}>
                {account === null && `${r.account.name}: `}
                {r.keyword} → {r.transferToAccount.name}
              </Text>
              <TouchableOpacity
                onPress={() =>
                  confirm(
                    "ルールを削除",
                    "このルールを削除します。以後の CSV 取込では自動判定されなくなります。",
                    () =>
                      run(async () => {
                        await deleteCardTransferRule(r.id);
                        return "ルールを削除しました。指定済みの明細はそのまま残ります。";
                      }),
                  )
                }
              >
                <Text style={screenStyles.danger}>削除</Text>
              </TouchableOpacity>
            </View>
          ))}
        </Card>
      )}

      {/* チャージを「未割り当て」から外している理由も、ここで示す（web 版と同じ） */}
      <Notice>
        {CARD_HELP.list}
        {history.status === "unassigned" ? ` ${CARD_HELP.postFilter}` : ""}
      </Notice>
      <TermList terms={CARD_TERMS} label="科目・チャージ・固定決済の説明" />

      <TxnRows
        source="card"
        history={history}
        categoryAccounts={categoryAccounts}
        viewMode={viewMode}
        accountName={accountName}
        movement={(t) =>
          t.transferToAccountId ? (
            <Text style={txnStyles.badge}>
              チャージ（{t.transferToAccount?.name ?? "指定済み"}）
            </Text>
          ) : t.chargeGroupId ? (
            // チャージ元の明細と対にした入金側。こちらも収支には計上しない
            <>
              <Text style={s.badgeIn}>チャージ入金</Text>
              <TouchableOpacity
                onPress={() =>
                  confirm("チャージ入金の紐付けを解除", CARD_HELP.chargeBadge, () =>
                    setCharge(t, null),
                  )
                }
              >
                <Text style={txnStyles.subLink}>解除</Text>
              </TouchableOpacity>
            </>
          ) : null
        }
        onPick={setPicking}
        onActions={setActions}
      />

      <TxnCategoryPicker
        source="card"
        txn={picking}
        accounts={categoryAccounts}
        run={run}
        onClose={() => setPicking(null)}
      />

      {actions && (
        <CardTxnActionsSheet
          txn={actions}
          registered={matchedRecurring(actions)}
          chargeTargets={chargeTargetsFor(actions)}
          onClose={() => setActions(null)}
          onCharge={(target) => {
            setChargeLink({ txn: actions, target });
            setActions(null);
          }}
          onUncharge={() => {
            setCharge(actions, null);
            setActions(null);
          }}
          onRegister={() => {
            const t = actions;
            setActions(null);
            const day = new Date(t.date).getDate();
            run(async () => {
              await postCardRecurringPayment({
                accountId: t.accountId,
                label: t.description,
                day,
                amount: Math.abs(t.amount),
                // 明細に付いている科目をそのまま引き継ぐ（未紐付けなら後から設定する）
                categoryAccountId: t.categoryAccountId,
              });
              return `毎月${day}日の固定決済として登録しました。サマリのフロー図にも表示されます。`;
            }, true);
          }}
          onRewrite={(r) => {
            const t = actions;
            setActions(null);
            const day = new Date(t.date).getDate();
            const amount = Math.round(Math.abs(t.amount));
            confirm(
              "固定決済を書き換え",
              `「${r.label}」は毎月${r.day}日・${yen(r.amount)}で登録済みです。この明細の内容（毎月${day}日・${yen(amount)}）で書き換えますか？`,
              () =>
                run(async () => {
                  await patchCardRecurringPayment(r.id, { day, amount });
                  return `毎月${day}日・${yen(amount)}に書き換えました。`;
                }, true),
            );
          }}
          onUnregister={(r) => {
            setActions(null);
            confirm("固定決済の登録を解除", `「${r.label}」の固定決済の登録を解除しますか？`, () =>
              run(async () => {
                await deleteCardRecurringPayment(r.id);
                return "固定決済の登録を解除しました。";
              }, true),
            );
          }}
          onDelete={() => {
            const t = actions;
            setActions(null);
            confirm(
              "明細を削除",
              `「${t.description}」を削除します。よろしいですか？`,
              () => run(() => deleteCardTransaction(t.accountId, t.id)),
              true,
            );
          }}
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

function CardTxnActionsSheet({
  txn,
  registered,
  chargeTargets,
  onClose,
  onCharge,
  onUncharge,
  onRegister,
  onRewrite,
  onUnregister,
  onDelete,
}: {
  txn: CardTransaction;
  registered: CardRecurringPayment | null;
  chargeTargets: LinkedAccount[];
  onClose: () => void;
  onCharge: (target: LinkedAccount) => void;
  onUncharge: () => void;
  onRegister: () => void;
  onRewrite: (r: CardRecurringPayment) => void;
  onUnregister: (r: CardRecurringPayment) => void;
  onDelete: () => void;
}) {
  return (
    <SheetModal visible title="明細の操作" subtitle={txnSubtitle("card", txn)} onClose={onClose}>
      <Text style={txnStyles.sheetSection}>チャージ先</Text>
      {txn.transferToAccountId ? (
        <ChargedTo
          name={txn.transferToAccount?.name}
          paired={txn.chargeGroupId !== null}
          onUncharge={onUncharge}
        />
      ) : txn.chargeGroupId ? (
        // 入金側は自分ではチャージ先を持たない
        <Text style={txnStyles.muted}>対象外</Text>
      ) : chargeTargets.length === 0 ? (
        <Text style={txnStyles.muted}>チャージ先未登録</Text>
      ) : (
        <ChargeTargetPicker targets={chargeTargets} onCharge={onCharge} />
      )}

      <Text style={txnStyles.sheetSection}>固定決済</Text>
      {isMovement(txn) ? (
        // チャージは資金の移動なので毎月の支払い項目にはしない
        <Text style={txnStyles.muted}>対象外</Text>
      ) : registered ? (
        <RegisteredMonthly
          registered={registered}
          differs={differsFromTxn(registered, txn)}
          unregisterVariant="danger"
          onUnregister={() => onUnregister(registered)}
          onRewrite={() => onRewrite(registered)}
        />
      ) : (
        <Button small label="固定決済として登録する" onPress={onRegister} />
      )}

      <Text style={txnStyles.sheetSection}>削除</Text>
      <Button small variant="danger" label="この明細を削除" onPress={onDelete} />
    </SheetModal>
  );
}

const s = StyleSheet.create({
  ruleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: "#f1f5f9",
  },
  ruleText: { fontSize: 12, color: "#475569", flex: 1 },
  badgeIn: {
    fontSize: 10,
    color: "#047857",
    backgroundColor: "#ecfdf5",
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
    overflow: "hidden",
  },
});
