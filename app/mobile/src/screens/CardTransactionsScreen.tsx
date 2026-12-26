// カード・電子マネー管理（web 版 /card-transactions のサマリと同じ。CSV 取込は web 版のみ）。
// 明細の一覧・カレンダーは、実績の画面の「履歴」「カレンダー」（出どころにカード・電子マネー）へ移した。
// クレジット・デビット・プリペイド・電子マネーは明細の構造が同じなので同じ画面で扱う。
// 銀行口座を起点にする引き落としの登録は銀行管理側の役割で、ここではチャージ先の指定と固定決済の登録を行う。
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import {
  deleteLinkedAccount,
  fetchAccounts,
  fetchLinkedAccounts,
  patchLinkedAccount,
  postLinkedAccount,
  type Account,
  type LinkedAccount,
  type ViewMode,
} from "../api";
import { CardSummary } from "../components/card/CardSummary";
import { AccountPickerModal } from "../components/CategoryPickerModal";
import { Button, Field, Input, Lead, Notice, Pills, SheetModal } from "../components/ui";
import { displayName } from "../shared/display-name";
import { CARD_HELP } from "../shared/help-texts";
import {
  isChargeableType,
  LINKED_ACCOUNT_TYPE_LABELS,
  LINKED_ACCOUNT_TYPES,
} from "../shared/linked-account-type";
import { BusinessUseSwitch } from "../components/BusinessUseControls";
import { ScreenLoading } from "../components/LoadingView";
import { confirmDelete } from "../components/confirmDelete";
import { pickerStyles, screenStyles } from "../components/styles";

const LEDGER_CATEGORIES = ["ASSET", "LIABILITY"] as const;

type CardForm = {
  id: number | null; // null = 新規
  name: string;
  type: LinkedAccount["type"];
  institution: string;
  lastFour: string;
  accountCode: string;
  note: string;
  /** 事業利用（個人事業主モードで表示・集計し、入ってくる明細も事業利用で入る） */
  businessUse: boolean;
};
const BLANK_CARD: CardForm = {
  id: null,
  name: "",
  type: "CREDIT_CARD",
  institution: "",
  lastFour: "",
  accountCode: "",
  note: "",
  businessUse: false,
};

const NAME_PLACEHOLDER: Record<string, string> = {
  E_MONEY: "例: モバイルSuica",
  PREPAID_CARD: "例: JAL Global Wallet",
  DEBIT_CARD: "例: 住信SBIデビット",
  CREDIT_CARD: "例: 楽天カード",
};

type Props = {
  viewMode: ViewMode;
  /** 「明細を見る」から、実績の画面の履歴でこのカードの明細を開く */
  onOpenHistory: (accountId: number) => void;
};

export function CardTransactionsScreen({ viewMode, onOpenHistory }: Props) {
  const [accounts, setAccounts] = useState<LinkedAccount[]>([]);
  const [categoryAccounts, setCategoryAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<CardForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pickingLedger, setPickingLedger] = useState(false);
  // 明細・フロー図を取り直すためのキー（プルで再読み込み・チャージ／固定決済の変更時）
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [list, cats] = await Promise.all([fetchLinkedAccounts(), fetchAccounts()]);
      setAccounts(list);
      setCategoryAccounts(cats);
    } catch (e) {
      setError(e instanceof Error ? e.message : "取得に失敗しました");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function onRefresh() {
    setRefreshing(true);
    await load();
    setReloadKey((k) => k + 1);
    setRefreshing(false);
  }

  const editingChargeSourceCount =
    form?.id != null ? (accounts.find((a) => a.id === form.id)?.chargeSourceCount ?? 0) : 0;

  async function saveCard() {
    if (!form) return;
    const doSave = async () => {
      setFormError(null);
      // 空文字は「未設定に戻す」意味を持たせたいので、編集時のみそのまま送る
      const body = {
        name: form.name,
        institution: form.institution,
        type: form.type,
        lastFour: form.lastFour || form.id !== null ? form.lastFour : undefined,
        accountCode: form.accountCode || form.id !== null ? form.accountCode : undefined,
        note: form.note || form.id !== null ? form.note : undefined,
        businessUse: form.businessUse,
      };
      try {
        if (form.id === null) {
          await postLinkedAccount(body);
        } else {
          await patchLinkedAccount(form.id, body);
        }
        setForm(null);
        await load();
        setReloadKey((k) => k + 1);
      } catch (e) {
        setFormError(e instanceof Error ? e.message : "保存に失敗しました");
      }
    };
    // チャージ先に選べない種別へ戻すときは、取り残される指定の件数を示して確認する
    if (form.id !== null && !isChargeableType(form.type) && editingChargeSourceCount > 0) {
      Alert.alert(
        "種別の変更",
        `このカードをチャージ先に指定している明細が ${editingChargeSourceCount} 件あります。` +
          `${LINKED_ACCOUNT_TYPE_LABELS[form.type]} に変更すると、以後このカードはチャージ先に選べなくなります（既存の指定はそのまま残ります）。変更してよいですか？`,
        [
          { text: "キャンセル", style: "cancel" },
          { text: "変更する", onPress: doSave },
        ],
      );
      return;
    }
    await doSave();
  }

  function confirmDeleteCard(a: LinkedAccount) {
    confirmDelete("削除", `「${a.name}」を削除してよいですか？`, async () => {
      await deleteLinkedAccount(a.id);
      await load();
    });
  }

  const ledgerLabel = (code: string) => {
    const a = categoryAccounts.find((x) => x.code === code);
    return a ? `${a.code} ${displayName(a, viewMode)}` : "なし";
  };

  if (loading) {
    return <ScreenLoading />;
  }

  return (
    <View style={screenStyles.root}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={screenStyles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        {error && <Notice tone="error">{error}</Notice>}
        <Lead>{CARD_HELP.page}</Lead>
        <CardSummary
          accounts={accounts}
          reloadKey={reloadKey}
          onAdd={() => {
            setFormError(null);
            // 個人事業主モードで足すカードは事業利用で始める
            setForm({ ...BLANK_CARD, businessUse: viewMode === "sole" });
          }}
          onEdit={(a) => {
            setFormError(null);
            setForm({
              id: a.id,
              name: a.name,
              type: a.type,
              institution: a.institution,
              lastFour: a.lastFour ?? "",
              accountCode: a.account?.code ?? "",
              note: a.note ?? "",
              businessUse: a.businessUse ?? false,
            });
          }}
          onDelete={confirmDeleteCard}
          onOpenHistory={onOpenHistory}
        />
      </ScrollView>

      {/* カード・電子マネーの登録／編集 */}
      <SheetModal
        visible={form !== null}
        title={form?.id === null ? "カード・電子マネー追加" : "カード・電子マネーを編集"}
        subtitle="電子マネー（Suica・PayPay 等）もここから登録すると、この画面で利用履歴を登録できます。銀行口座の登録は「銀行管理」の「銀行追加」から行います。"
        onClose={() => setForm(null)}
        footer={
          <Button
            label={form?.id === null ? "登録" : "保存"}
            disabled={!form?.name || !form?.institution}
            onPress={saveCard}
          />
        }
      >
        {form && (
          <>
            {/* 種別は登録後も変更できる（取り違えて登録したカードをチャージ先に選べるようにするため） */}
            <Field label="種別">
              <Pills
                scroll={false}
                options={LINKED_ACCOUNT_TYPES.map((t) => ({
                  value: t,
                  label: LINKED_ACCOUNT_TYPE_LABELS[t],
                }))}
                value={form.type}
                onChange={(type) => setForm({ ...form, type })}
              />
              <Text style={s.muted}>
                デビット・プリペイド・電子マネーは、他のカードや銀行口座の明細から「チャージ先」として選べるようになります。
                後払いのクレジットカードは残高を持たないため選べません。
              </Text>
              {form.id !== null && !isChargeableType(form.type) && editingChargeSourceCount > 0 && (
                <Text style={s.warn}>
                  このカードをチャージ先に指定している明細が {editingChargeSourceCount} 件あります。
                  クレジットカードに変更すると、以後このカードはチャージ先に選べなくなります（既存の指定はそのまま残ります）。
                </Text>
              )}
            </Field>
            <Field label="名称 *">
              <Input
                value={form.name}
                placeholder={NAME_PLACEHOLDER[form.type]}
                onChangeText={(name) => setForm({ ...form, name })}
              />
            </Field>
            <Field label={form.type === "E_MONEY" ? "発行会社・サービス *" : "カード会社 *"}>
              <Input
                value={form.institution}
                placeholder={form.type === "E_MONEY" ? "例: JR東日本" : "例: 楽天カード株式会社"}
                onChangeText={(institution) => setForm({ ...form, institution })}
              />
            </Field>
            <Field label="下4桁">
              <Input
                value={form.lastFour}
                placeholder="1234"
                maxLength={4}
                keyboardType="number-pad"
                onChangeText={(lastFour) => setForm({ ...form, lastFour })}
              />
            </Field>
            <Field label="紐付き勘定科目">
              <TouchableOpacity style={pickerStyles.picker} onPress={() => setPickingLedger(true)}>
                <Text style={pickerStyles.pickerText}>
                  {form.accountCode ? ledgerLabel(form.accountCode) : "なし"}
                </Text>
              </TouchableOpacity>
            </Field>
            <Field label="メモ">
              <Input
                value={form.note}
                placeholder="任意"
                onChangeText={(note) => setForm({ ...form, note })}
              />
            </Field>
            <BusinessUseSwitch
              kind="account"
              value={form.businessUse}
              onChange={(businessUse) => setForm({ ...form, businessUse })}
            />
            {formError && <Notice tone="error">{formError}</Notice>}
          </>
        )}
      </SheetModal>

      <AccountPickerModal
        visible={pickingLedger}
        accounts={categoryAccounts}
        categories={LEDGER_CATEGORIES}
        title="紐付き勘定科目"
        clearLabel="なし"
        currentId={categoryAccounts.find((a) => a.code === form?.accountCode)?.id ?? null}
        onSelect={(a) => {
          if (form) setForm({ ...form, accountCode: a?.code ?? "" });
          setPickingLedger(false);
        }}
        onClose={() => setPickingLedger(false)}
      />
    </View>
  );
}

const s = StyleSheet.create({
  muted: { fontSize: 11, color: "#94a3b8", lineHeight: 16 },
  warn: { fontSize: 11, color: "#b45309", lineHeight: 16, marginTop: 4 },
});
