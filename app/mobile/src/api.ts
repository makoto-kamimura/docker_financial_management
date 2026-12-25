import Constants from "expo-constants";
import * as SecureStore from "expo-secure-store";
import type { BudgetCellItem } from "./shared/budget-cell-detail";
import type { VarianceRow } from "./shared/budget-cycle";
import type { ViewMode } from "./shared/display-name";
import type { PersonalAssetCategory } from "./shared/labels";
import type { BuildingStructure, ValuationMethod, ValueTrend } from "./shared/asset-valuation";
import type { Loan } from "./shared/loan-schedule";
import { scopeOfMode, withScope } from "./shared/business-use";
import { File as FsFile, Paths } from "expo-file-system";
import type { TaxEstimate, TaxInputs, TaxLedger } from "./shared/tax-estimate";

const _devHost = Constants.expoConfig?.hostUri?.split(":")[0] ?? "localhost";
const API_BASE_URL: string = process.env.EXPO_PUBLIC_API_BASE_URL ?? `http://${_devHost}:3000/api`;

const TIMEOUT_MS = 10_000;

// ネイティブアプリであることをサーバへ明示するヘッダ（web/src/lib/server/csrf.ts と対の値）。
// ブラウザはクロスサイトのリクエストにカスタムヘッダを付けられない（プリフライトが必要で、
// 本 API は CORS を許可していない）ため、このヘッダがあれば CSRF ではないと判断できる。
const CLIENT_HEADER = "X-Requested-With";
const CLIENT_HEADER_VALUE = "fm-mobile";

function fetchWithTimeout(
  url: string,
  init?: RequestInit,
  timeoutMs = TIMEOUT_MS,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  // credentials: "omit" は必須。React Native は Cookie ストア（iOS: NSHTTPCookieStorage /
  // Android: okhttp CookieJar）を既定で有効にしているため、ログイン成功時にサーバが返す
  // セッション Cookie が保存され、以降の全リクエストに自動付与されてしまう。
  // 本アプリの認証は Bearer トークンのみで Cookie は不要な一方、Cookie が付くと
  // サーバの CSRF 検査（Origin/Sec-Fetch を送らないクライアントで Cookie だけがある場合は
  // フェイルクローズ）に該当し、2 回目以降のログインが 403 forbidden: invalid origin になる。
  return fetch(url, {
    ...init,
    credentials: "omit",
    headers: {
      ...((init?.headers as Record<string, string>) ?? {}),
      [CLIENT_HEADER]: CLIENT_HEADER_VALUE,
    },
    signal: ctrl.signal,
  }).finally(() => clearTimeout(timer));
}

// ── セッション・モード管理 ─────────────────────────────────────────────
// S-14: セッショントークンは端末の Keychain / Keystore（expo-secure-store）に永続化する。
// AsyncStorage は平文保存でありトークンの保管先として使わない。
const SESSION_STORE_KEY = "fm_session_token";

let _session = "";
// F-11: ステップ導線と整合させ、初期値は household とする（メモリ内保持のため常に起動時の既定値）
let _viewMode: ViewMode = "household";

export function getSession() {
  return _session;
}

// メモリ上のセッションを更新し、SecureStore への永続化を行う（await 可能）。
export async function setSession(token: string) {
  _session = token;
  await SecureStore.setItemAsync(SESSION_STORE_KEY, token).catch((e) => {
    console.warn("[secure-store] failed to persist session:", e);
  });
}

export async function clearSession() {
  _session = "";
  await SecureStore.deleteItemAsync(SESSION_STORE_KEY).catch(() => {});
}

// アプリ起動時に呼び出す。SecureStore に保存済みのトークンがあれば読み込み、
// GET /api/auth/me で有効性を確認したうえでユーザー情報を返す。
// - トークンが無効（401 等）: SecureStore からも削除し null を返す
// - ネットワークエラー: トークンは保持したまま（次回起動時に再試行できるように）null を返す
export async function restoreSession(): Promise<UserInfo | null> {
  const token = await SecureStore.getItemAsync(SESSION_STORE_KEY).catch(() => null);
  if (!token) return null;
  _session = token;

  try {
    const res = await apiFetch("/auth/me");
    if (!res.ok) {
      await clearSession();
      return null;
    }
    const json = await res.json();
    if (!json.user) {
      await clearSession();
      return null;
    }
    return { id: json.user.id, name: json.user.name, role: json.user.role };
  } catch {
    _session = "";
    return null;
  }
}

export function getViewMode() {
  return _viewMode;
}
export function setViewMode(m: ViewMode) {
  // F-10: ステップ進捗チェックリストの「モード切替経験」判定に使う（web の localStorage 相当）
  if (_viewMode !== m) _viewModeSwitched = true;
  _viewMode = m;
}

let _viewModeSwitched = false;
export function hasSwitchedViewMode() {
  return _viewModeSwitched;
}

// 実績・口座・予算を範囲（家庭・事業）で分けて返す API に付ける範囲。個人事業主モードは事業の分（?scope=business）。
// 範囲は呼んだときの表示モードで決まるので、画面は表示モードが変わったら読み直す
function scoped(path: string): string {
  return withScope(path, scopeOfMode(_viewMode));
}

// 表示モードの型は web と共有する（shared/display-name.ts）
export type { ViewMode };
export { VIEW_MODES } from "./shared/mode-labels";

function apiFetch(path: string, init?: RequestInit, timeoutMs?: number): Promise<Response> {
  const headers: Record<string, string> = {
    ...((init?.headers as Record<string, string>) ?? {}),
  };
  if (_session) headers["Authorization"] = `Bearer ${_session}`;
  return fetchWithTimeout(`${API_BASE_URL}${path}`, { ...init, headers }, timeoutMs);
}

// 明細の事業利用と按分（%）。按分は API が文字列（Decimal）で返すことがあるので数値に直す
export type BusinessFields = { businessUse: boolean; businessRatio: number | null };
function withBusiness<T extends { businessUse?: boolean; businessRatio?: unknown }>(
  row: T,
): T & BusinessFields {
  return {
    ...row,
    businessUse: row.businessUse ?? false,
    businessRatio:
      row.businessRatio === null || row.businessRatio === undefined
        ? null
        : Number(row.businessRatio),
  };
}

// JSON を送るリクエストの init（POST / PATCH / PUT）
function jsonInit(method: "POST" | "PATCH" | "PUT", body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

// API のエラー本文（{ error: string } もしくは Zod の flatten）から表示用の文言を取り出す
function errorMessage(json: unknown, fallback: string): string {
  const err = (json as { error?: unknown } | null)?.error;
  return typeof err === "string" && err ? err : fallback;
}

// レスポンス本文を JSON で返す。失敗時はサーバーのエラー文言（無ければ fallback）で例外にする。
async function request<T>(
  path: string,
  fallback: string,
  init?: RequestInit,
  timeoutMs?: number,
): Promise<T> {
  const res = await apiFetch(path, init, timeoutMs);
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(errorMessage(json, fallback));
  return json as T;
}

// ── Auth ──────────────────────────────────────────────────────────────
export type UserInfo = { id: number; name: string; role: string };

// S-15: MFA 有効ユーザーは 1 段階目（パスワード）成功時にセッションを発行せず
// { mfaRequired: true, mfaToken } を返す。呼び出し側は status で分岐する。
export type LoginResult =
  | { status: "success"; user: UserInfo }
  | { status: "mfaRequired"; mfaToken: string };

export async function login(email: string, password: string): Promise<LoginResult> {
  let res: Response;
  try {
    res = await fetchWithTimeout(`${API_BASE_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch (e) {
    const msg =
      e instanceof Error && e.name === "AbortError"
        ? `サーバーに接続できません（${API_BASE_URL}）\nDockerが起動しているか確認してください。`
        : `ネットワークエラー: ${e instanceof Error ? e.message : String(e)}`;
    throw new Error(msg);
  }
  const json = await res.json().catch(() => ({}));
  if (res.ok) {
    await setSession(json.data.sessionId as string);
    return {
      status: "success",
      user: { id: json.data.id, name: json.data.name, role: json.data.role },
    };
  }
  if (res.status === 401 && json.mfaRequired && json.mfaToken) {
    return { status: "mfaRequired", mfaToken: json.mfaToken as string };
  }
  throw new Error(json.error ?? "ログインに失敗しました");
}

// ログイン第 2 段階。TOTP コードまたはリカバリーコードで認証を完了しセッションを発行する。
export async function verifyMfa(
  mfaToken: string,
  input: { code?: string; recoveryCode?: string },
): Promise<UserInfo> {
  let res: Response;
  try {
    res = await fetchWithTimeout(`${API_BASE_URL}/auth/mfa/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mfaToken, ...input }),
    });
  } catch (e) {
    const msg =
      e instanceof Error && e.name === "AbortError"
        ? `サーバーに接続できません（${API_BASE_URL}）\nDockerが起動しているか確認してください。`
        : `ネットワークエラー: ${e instanceof Error ? e.message : String(e)}`;
    throw new Error(msg);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "認証コードの確認に失敗しました");
  await setSession(json.data.sessionId as string);
  return { id: json.data.id, name: json.data.name, role: json.data.role };
}

export async function logout(): Promise<void> {
  await apiFetch("/auth/logout", { method: "POST" });
  await clearSession();
}

// ── 共通型 ────────────────────────────────────────────────────────────
export type Account = {
  id: number;
  code: string;
  name: string;
  category: string;
  soleName?: string | null;
  corporateName?: string | null;
};

// ── KPI ───────────────────────────────────────────────────────────────
export type KpiData = {
  period: string;
  revenue: number;
  grossProfit: number;
  grossMargin: number;
  operatingProfit: number;
  operatingMargin: number;
  /** 期首（12 月決算なら 1 月）から対象月までの累計 */
  ytd: number;
};

// 対象月の予算（web 版 KPI カードの「予算 ◯円（達成率 ◯%）」行と同じ内容）
export type KpiBudget = {
  revenue: number;
  cogs: number;
  expense: number;
  grossProfit: number;
  operatingProfit: number;
  revenueRate: number | null;
  expenseRate: number | null;
  operatingProfitRate: number | null;
};

// 期（決算月で締める 1 年）の着地見込みと、その時点の達成率。
// 未入力の月は入力済み月の平均で埋め、残りの月は移動平均で予測する（web の lib/accounting/kpi.ts）
export type AnnualOutlook = {
  /** 決算月（1〜12） */
  closingMonth: number;
  /** 期首・期末の月キー（"YYYY-MM"） */
  startKey: string;
  endKey: string;
  /** 実績として扱う最後の月（実績を確定した月）。これより後は予測で見積もる */
  actualThroughKey: string;
  ytd: number;
  elapsedMonths: number;
  enteredMonths: number;
  missingMonths: number;
  estimatedMissing: number;
  remainingMonths: number;
  forecastRemaining: number;
  projected: number;
  progressRate: number | null;
};

export type KpiResponse = {
  kpi: KpiData | null;
  budget: KpiBudget | null;
  /** 実績のある月（昇順）。対象月セレクタの候補に使う */
  periods: string[];
  annual: AnnualOutlook | null;
  /** 利益（家計では貯蓄額）の年間見込み */
  annualProfit: AnnualOutlook | null;
};

// period 省略時はサーバー既定（現在月以前で最も新しい実績月）
export async function fetchKpi(period?: string): Promise<KpiResponse> {
  const json = await request<Partial<KpiResponse>>(
    scoped(period ? `/kpi?period=${period}` : "/kpi"),
    "KPI の取得に失敗しました",
  );
  return {
    kpi: json.kpi ?? null,
    budget: json.budget ?? null,
    periods: json.periods ?? [],
    annual: json.annual ?? null,
    annualProfit: json.annualProfit ?? null,
  };
}

// ── ステップ進捗（F-10 オンボーディング）──────────────────────────────
export type OnboardingSteps = {
  hasIncomeBudget: boolean;
  hasExpenseBudget: boolean;
  hasBankAccount: boolean;
  hasPersonalAsset: boolean;
  hasLoan: boolean;
};

export async function fetchOnboardingSteps(): Promise<OnboardingSteps> {
  const res = await apiFetch("/onboarding/steps");
  if (!res.ok) throw new Error("ステップ進捗の取得に失敗しました");
  const json = await res.json();
  return json.data;
}

// ── 実績 ──────────────────────────────────────────────────────────────
export async function fetchAccounts(): Promise<Account[]> {
  const json = await request<{ data?: Account[] }>("/accounts", "勘定科目の取得に失敗しました");
  return json.data ?? [];
}

// 実績 1 行の出どころ（GET /financials/matrix）。セルの内訳で表示する
export type RecordSource = {
  kind: "cash" | "bank" | "card" | "journal" | "direct";
  date: string | null;
  description: string | null;
  accountName: string | null;
};

// 科目 × 月の表の元になる実績 1 行
export type FinancialRecordRow = {
  id: number;
  amount: number;
  account: { id: number; code: string; name: string; category: string };
  period: { fiscalYear: number; month: number };
  /** 仕訳と連動した実績 */
  journalEntryId: number | null;
  createdAt: string;
  source: RecordSource;
};

export async function fetchFinancialMatrix(year?: number): Promise<{
  year: number;
  years: number[];
  data: FinancialRecordRow[];
  /** 実績を確定済みの月 */
  confirmedMonths: number[];
}> {
  const json = await request<{
    year: number;
    years?: number[];
    data?: FinancialRecordRow[];
    confirmedMonths?: number[];
  }>(
    scoped(year ? `/financials/matrix?year=${year}` : "/financials/matrix"),
    "実績の取得に失敗しました",
  );
  return {
    year: json.year,
    years: json.years ?? [],
    data: (json.data ?? []).map((r) => ({ ...r, amount: Number(r.amount) })),
    confirmedMonths: json.confirmedMonths ?? [],
  };
}

// ── 現金の明細（実績管理の「現金」のカレンダーと履歴。GET/POST/DELETE /actuals）──────────
// 科目を付けた明細がそのまま実績になる（科目×月へ直接入れる実績はやめた。web 版と同じ）
export type CashEntry = {
  id: number;
  date: string;
  description: string;
  /** +入金 / −出金 */
  amount: number;
  categoryAccountId: number | null;
  categoryAccount: Account | null;
  /** 証憑（レシートの写真など） */
  receipts?: { id: number; fileName: string; fileUrl: string }[];
} & BusinessFields;

/** その月の現金の明細（カレンダー） */
export async function fetchActuals(year: number, month: number): Promise<CashEntry[]> {
  const json = await request<{ data?: CashEntry[] }>(
    `/actuals?year=${year}&month=${month}`,
    "実績の取得に失敗しました",
  );
  return (json.data ?? []).map((e) => withBusiness({ ...e, amount: Number(e.amount) }));
}

/** 直近 200 件の現金の明細（履歴） */
export async function fetchCashEntries(): Promise<CashEntry[]> {
  const json = await request<{ data?: CashEntry[] }>("/actuals", "履歴の取得に失敗しました");
  return (json.data ?? []).map((e) => withBusiness({ ...e, amount: Number(e.amount) }));
}

/** 現金の明細の登録。learn なら摘要と科目の組を学習ルールに覚える。登録した明細を返す */
export async function postActual(data: {
  date: string;
  description: string;
  accountCode: string;
  amount: number;
  direction: "income" | "expense";
  learn?: boolean;
  /** 事業利用（個人事業主モードで付ける）。按分を null にすると科目の事業利用按分の割合（無ければ 100%） */
  businessUse?: boolean;
  businessRatio?: number | null;
  /** 仮の明細（撮ったレシート）から登録するとき。仮の写真は証憑に付け替わり、仮は消える */
  draftId?: number;
  /** 仮から登録するときの、セルフメディケーション税制の対象の額と品目（証憑に残す） */
  selfMedication?: SelfMedicationDraft;
}): Promise<CashEntry> {
  const json = await request<{ data: CashEntry }>(
    "/actuals",
    "登録に失敗しました",
    jsonInit("POST", data),
  );
  return json.data;
}

// ── レシートの読み取り（GET/POST /actuals/receipt-scan）と証憑（POST /actuals/[id]/receipts）──
// 有料プランは高精度（Claude）、無料プランは簡易（サーバーの中の OCR）で読む。web 版と同じ API。
// 有料プランの申し込みは web だけで行う（アプリには申し込みの画面もリンクも置かない）。
export type ReceiptEngine = "claude" | "tesseract";

export type ReceiptScanStatus = {
  engine: ReceiptEngine;
  plan: "free" | "premium";
  limit: number;
  remaining: number;
  /** 使えないときの理由（使えるなら null） */
  reason: string | null;
  /** 有料プランにすると高精度で読めるか */
  upgradeAvailable: boolean;
};

export type ReceiptScanResult = {
  draft: {
    date: string | null;
    merchant: string | null;
    total: number | null;
    /** selfMedication はセルフメディケーション税制の対象品（古いサーバーの応答には無い） */
    items: { name: string; amount: number; selfMedication?: boolean }[];
    /** 印字されたセルフメディケーション税制の対象額 */
    selfMedicationTotal?: number | null;
    paymentMethod: "cash" | "card" | "emoney" | "unknown";
  };
  engine: ReceiptEngine;
  remaining: number;
  /** 画質の警告（読めなかった項目があれば撮り直しを案内する。古いサーバーの応答には無い） */
  warnings?: string[];
  suggestedAccount: {
    code: string;
    name: string;
    category: string;
    /** 学習ルールが事業利用を決めていれば、その事業利用 */
    business?: { businessUse: boolean; businessRatio: number | null } | null;
  } | null;
};

export async function fetchReceiptScanStatus(): Promise<ReceiptScanStatus> {
  const json = await request<{ data: ReceiptScanStatus }>(
    "/actuals/receipt-scan",
    "読み取りの状態を取得できませんでした",
  );
  return json.data;
}

// 読み取り（Claude）と写真の送信は、通常の API より時間がかかる
const SCAN_TIMEOUT_MS = 90_000;
const UPLOAD_TIMEOUT_MS = 30_000;

// expo/fetch（Expo の標準 fetch）は React Native 流の { uri, name, type } を送れない
// （Unsupported FormDataPart implementation）。bytes() を持つパートなら、name と type を
// そのまま multipart の見出しにして送る。File をそのまま入れると名前が端末の一時ファイル名になる
function photoForm(uri: string, name = "receipt.jpg"): FormData {
  const body = new FormData();
  body.append("file", {
    name,
    type: "image/jpeg",
    bytes: () => new FsFile(uri).bytes(),
  } as unknown as Blob);
  return body;
}

// ── 仮の明細（GET/POST /actuals/drafts・DELETE /actuals/drafts/[id]・POST /actuals/drafts/[id]/read）──
// 撮ったらすぐ仮で保存し、読み取りはサーバーがあとで進める。仮は集計に入らない。
// 確かめて登録する（postActual の draftId）と現金の明細になる。web 版と同じ API。
export type ReceiptDraftView = {
  id: number;
  /** 撮ったときに選んでいた日（YYYY-MM-DD） */
  date: string;
  status: "READING" | "READ" | "FAILED";
  /** 読み取った結果（READ のときだけ） */
  result: Pick<ReceiptScanResult, "draft" | "suggestedAccount" | "warnings"> | null;
  /** 読み取れなかった理由（FAILED のときだけ） */
  error: string | null;
  /** /api から始まる写真の URL（表示は authedImage で） */
  photo: { id: number; fileName: string; fileUrl: string } | null;
  createdAt: string;
};

/** 撮ったレシートの写真（JPEG）を、選んでいた日で仮の明細として保存する（読み取りは待たない） */
export async function createReceiptDraft(uri: string, date: string): Promise<ReceiptDraftView> {
  const body = photoForm(uri);
  body.append("date", date);
  const json = await request<{ data: ReceiptDraftView }>(
    "/actuals/drafts",
    "保存に失敗しました",
    { method: "POST", body },
    UPLOAD_TIMEOUT_MS,
  );
  return json.data;
}

/** 仮の一覧（年月を渡すと、撮ったときに選んでいた日がその月のもの） */
export async function fetchReceiptDrafts(
  year?: number,
  month?: number,
): Promise<ReceiptDraftView[]> {
  const q = year !== undefined && month !== undefined ? `?year=${year}&month=${month}` : "";
  const json = await request<{ data: ReceiptDraftView[] }>(
    `/actuals/drafts${q}`,
    "仮の明細を取得できませんでした",
  );
  return json.data;
}

export async function deleteReceiptDraft(id: number): Promise<void> {
  await request(`/actuals/drafts/${id}`, "削除に失敗しました", { method: "DELETE" });
}

export async function rereadReceiptDraft(id: number): Promise<void> {
  await request(`/actuals/drafts/${id}/read`, "読み取り直せませんでした", { method: "POST" });
}

/** 撮ったレシートの写真（JPEG）を読み取る。登録はしない */
export async function scanReceipt(uri: string): Promise<ReceiptScanResult> {
  const json = await request<{ data: ReceiptScanResult }>(
    "/actuals/receipt-scan",
    "読み取りに失敗しました",
    { method: "POST", body: photoForm(uri) },
    SCAN_TIMEOUT_MS,
  );
  return json.data;
}

export type SelfMedicationDraft = { amount: number; items: { name: string; amount: number }[] };

/**
 * 登録した現金の明細に、レシートの写真を証憑として付ける。
 * selfMedication を渡すと、セルフメディケーション税制の対象の額と品目も残す（控除・確定申告で使う）
 */
export async function attachActualReceipt(
  id: number,
  uri: string,
  selfMedication?: SelfMedicationDraft | null,
): Promise<void> {
  const body = photoForm(uri);
  if (selfMedication) {
    body.append("selfMedicationAmount", String(selfMedication.amount));
    body.append("selfMedicationItems", JSON.stringify(selfMedication.items));
  }
  await request(
    `/actuals/${id}/receipts`,
    "写真の保存に失敗しました",
    { method: "POST", body },
    UPLOAD_TIMEOUT_MS,
  );
}

// ── 控除・確定申告の書類のファイル（GET/POST /tax-return/documents・DELETE /tax-return/documents/[id]）──
export type TaxDocumentFile = {
  id: number;
  docId: string;
  fileName: string;
  fileType: string;
  /** /api から始まる配信の URL。画像の表示は authedImage で */
  fileUrl: string;
  uploadedAt: string;
};

export type SelfMedicationReceipt = {
  id: number;
  date: string | null;
  merchant: string;
  amount: number;
  items: { name: string; amount: number }[];
  fileName: string;
  fileType: string;
  fileUrl: string;
};

export async function fetchTaxDocuments(
  year: number,
): Promise<{ documents: TaxDocumentFile[]; selfMedicationReceipts: SelfMedicationReceipt[] }> {
  const json = await request<{
    data: { documents: TaxDocumentFile[]; selfMedicationReceipts: SelfMedicationReceipt[] };
  }>(`/tax-return/documents?year=${year}`, "書類の一覧を取得できませんでした");
  return json.data;
}

/** 撮った証明書の写真（JPEG）を、書類（docId）のファイルとして残す */
export async function uploadTaxDocument(year: number, docId: string, uri: string): Promise<void> {
  const body = photoForm(uri, `${docId}.jpg`);
  body.append("year", String(year));
  body.append("docId", docId);
  await request(
    "/tax-return/documents",
    "写真の保存に失敗しました",
    { method: "POST", body },
    UPLOAD_TIMEOUT_MS,
  );
}

export async function deleteTaxDocument(id: number): Promise<void> {
  await request(`/tax-return/documents/${id}`, "削除に失敗しました", { method: "DELETE" });
}

/** 認証の要る画像（/api/... の URL）を Image に渡す形にする */
export function authedImage(fileUrl: string): { uri: string; headers: Record<string, string> } {
  return {
    uri: `${API_BASE_URL}${fileUrl.replace(/^\/api/, "")}`,
    headers: _session ? { Authorization: `Bearer ${_session}` } : {},
  };
}

export async function deleteActual(id: number): Promise<void> {
  await request(`/actuals?id=${id}`, "削除に失敗しました", { method: "DELETE" });
}

/** 現金の明細の科目を変える（null で未割り当てに戻す。科目を付けたときは学習する） */
export async function categorizeCashEntry(
  id: number,
  categoryAccountId: number | null,
): Promise<void> {
  await request(
    `/actuals/${id}/categorize`,
    "科目の設定に失敗しました",
    jsonInit("PATCH", { categoryAccountId, learn: categoryAccountId !== null }),
  );
}

// ── 総資産サマリ（実物資産・銀行口座残高・ローンを含む純資産）──────────────
// ホームの KPI の対象月の時点で出す（時点は月末、今月なら今日）
export type NetWorthSummary = {
  year: number;
  month: number;
  /** 時点（YYYY-MM-DD） */
  asOf: string;
  isCurrentMonth: boolean;
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
  breakdown: { key: string; label: string; amount: number }[];
};

export async function fetchNetWorthSummary(year: number, month: number): Promise<NetWorthSummary> {
  return request<NetWorthSummary>(
    scoped(`/assets/summary?year=${year}&month=${month}`),
    "総資産サマリの取得に失敗しました",
  );
}

// ── 総借入サマリ（ホームの KPI の対象月の時点。GET /loans/summary）──────────────
export type LoanSummary = {
  year: number;
  month: number;
  /** 時点（YYYY-MM-DD）。月末、今月なら今日 */
  asOf: string;
  isCurrentMonth: boolean;
  totalBalance: number;
  totalMonthlyPayment: number;
  totalBorrowed: number;
  loans: {
    id: number;
    lenderName: string;
    loanType: string;
    assetName: string | null;
    balance: number;
    monthlyPayment: number;
    /** 年利（小数。0.0131 = 1.31%） */
    interestRate: number;
    repaymentDate: string;
  }[];
};

export async function fetchLoanSummary(year: number, month: number): Promise<LoanSummary> {
  const json = await request<{ data: LoanSummary }>(
    scoped(`/loans/summary?year=${year}&month=${month}`),
    "総借入サマリの取得に失敗しました",
  );
  return json.data;
}

// 口座残高サマリ（ホーム。web 版 GET /api/bank-accounts/summary）
export type BankSummary = {
  year: number;
  month: number;
  /** 時点（YYYY-MM-DD）。月末、今月なら今日 */
  asOf: string;
  isCurrentMonth: boolean;
  totalBalance: number;
  /** 明細を最後に登録した日時 */
  lastUpdatedAt: string | null;
  accounts: { id: number; name: string; bankName: string; balance: number }[];
};

export async function fetchBankSummary(year: number, month: number): Promise<BankSummary> {
  const json = await request<{ data: BankSummary }>(
    scoped(`/bank-accounts/summary?year=${year}&month=${month}`),
    "口座残高サマリの取得に失敗しました",
  );
  return json.data;
}

// 銀行管理の残高の推移（web 版 GET /api/bank-accounts/cash-outlook）。
// 合計の先は予算と実績の収支、口座ごとの先は毎月の入出金から見込んだ月末残高
export type CashOutlook = {
  months: string[];
  currentKey: string;
  total: number[];
  totalBasis: ("actual" | "budget" | "rule")[];
  accounts: { id: number; name: string; balance: number; values: number[] }[];
};

export async function fetchCashOutlook(): Promise<CashOutlook> {
  return request<CashOutlook>(
    scoped("/bank-accounts/cash-outlook"),
    "残高の推移の取得に失敗しました",
  );
}

// ── 予算 ──────────────────────────────────────────────────────────────
// GET /budgets の 1 行（web 版 予算管理と同じ形）
export type BudgetRow = {
  id: number;
  amount: number;
  account: { id: number; code: string; name: string; category: string };
  period: { fiscalYear: number; month: number };
};

// ローン返済の自動計上分（住宅ローンに限らず全ローン）
export type LoanOverlayRow = {
  accountId: number;
  accountCode: string;
  month: number;
  amount: number;
};

// 実物資産に紐付く負債の残高を解消予定月まで月割りした自動計上分
export type PersonalAssetDebtOverlayRow = {
  accountId: number;
  accountCode: string;
  assetName: string;
  month: number;
  amount: number;
};

export type BudgetResponse = {
  budgets: BudgetRow[];
  /** 期間が登録済みの年度（昇順） */
  years: number[];
  loanOverlay: LoanOverlayRow[];
  personalAssetDebtOverlay: PersonalAssetDebtOverlayRow[];
  /** 予算を確定済みの月（編集できない） */
  confirmedMonths: number[];
  /** カレンダーで登録した予算（セルの内訳に出す） */
  items: (BudgetCellItem & { accountCode: string; month: number })[];
};

export async function fetchBudgets(year: number): Promise<BudgetResponse> {
  const json = await request<{
    data?: BudgetRow[];
    years?: number[];
    loanOverlay?: LoanOverlayRow[];
    personalAssetDebtOverlay?: PersonalAssetDebtOverlayRow[];
    confirmedMonths?: number[];
    items?: BudgetResponse["items"];
  }>(scoped(`/budgets?year=${year}`), "予算データの取得に失敗しました");
  return {
    budgets: (json.data ?? []).map((b) => ({ ...b, amount: Number(b.amount) })),
    years: json.years ?? [],
    loanOverlay: json.loanOverlay ?? [],
    personalAssetDebtOverlay: json.personalAssetDebtOverlay ?? [],
    confirmedMonths: json.confirmedMonths ?? [],
    items: (json.items ?? []).map((i) => ({ ...i, amount: Number(i.amount) })),
  };
}

// 予算管理のカレンダーで登録した予算（web 版 /api/budget-items）。登録・削除でその科目・月の予算が増減する
export type BudgetItemRow = {
  id: number;
  date: string;
  description: string;
  amount: number;
  account: { code: string; name: string; category: string };
};

export async function fetchBudgetItems(year: number, month: number): Promise<BudgetItemRow[]> {
  const json = await request<{ data?: BudgetItemRow[] }>(
    scoped(`/budget-items?year=${year}&month=${month}`),
    "予算の取得に失敗しました",
  );
  return (json.data ?? []).map((i) => ({ ...i, amount: Number(i.amount) }));
}

export async function postBudgetItem(data: {
  date: string;
  accountCode: string;
  description: string;
  amount: number;
}): Promise<void> {
  await request(scoped("/budget-items"), "予算の登録に失敗しました", jsonInit("POST", data));
}

export async function deleteBudgetItem(id: number): Promise<void> {
  await request(`/budget-items/${id}`, "予算の削除に失敗しました", { method: "DELETE" });
}

// 登録・更新（同じ科目・月があれば上書き）
export async function postBudget(data: {
  accountCode: string;
  fiscalYear: number;
  month: number;
  amount: number;
}): Promise<void> {
  await request(scoped("/budgets"), "予算の保存に失敗しました", jsonInit("POST", data));
}

export async function deleteBudget(id: number): Promise<void> {
  await request(`/budgets/${id}`, "予算の削除に失敗しました", { method: "DELETE" });
}

// ── 予算と実績の確定（GET /cycle-status・/budgets/variance、POST/DELETE /budgets/confirm・/actuals/confirm）──
/** 実績の入力状況の判定に使うソース（銀行口座・カード・電子マネー）と明細の最終日 */
export type ActualsSource = {
  kind: "bank" | "card";
  id: number;
  name: string;
  typeLabel: string;
  /** YYYY-MM-DD。明細が無ければ null（判定に含めない） */
  lastDate: string | null;
};

export type BudgetVarianceRow = VarianceRow & {
  soleName: string | null;
  corporateName: string | null;
};

/** 月ごとの流れ（① 予算確定 → ② 実績確定 → ③ 翌月の予算確定）の状況（GET /cycle-status） */
export type CycleStatus = {
  year: number;
  month: number;
  next: { year: number; month: number };
  confirmedAt: string | null;
  nextConfirmedAt: string | null;
  /** 前月の予算が確定済みで実績が未確定（この月の予算はまだ確定できない） */
  prevActualsPending: boolean;
  /** この月の実績の入力状況と確定状況 */
  actuals: {
    confirmedAt: string | null;
    /** 実績が 1 件でも記録されているか（明細のそろい具合とは別） */
    recorded: boolean;
    /** 全ソースの明細が月末日までそろっているか */
    entered: boolean;
    coveredThrough: string | null;
    monthEnd: string;
    sources: ActualsSource[];
    lagging: { kind: ActualsSource["kind"]; id: number }[];
    /** 科目が付いていない明細の件数 */
    unassigned: number;
    /** 仮の明細（撮ったレシートで、まだ確かめていないもの）の件数。古いサーバーの応答には無い */
    drafts?: number;
    /** 確定時点の記録（口座・カードごとの最終日と「当月末まで変動なし」の印）。未確定・古い確定は null */
    confirmedCoverage: CoverageSnapshot | null;
  };
};

/** 実績を確定したときに記録した、確定時点の明細の状況 */
export type CoverageSnapshot = {
  monthEnd: string;
  coveredThrough: string | null;
  sources: (ActualsSource & { noChange: boolean })[];
};

/** 最後に実績を確定した月（YYYY-MM）。予実差確認などの既定の月に使う（GET /cycle-status/latest） */
export async function fetchLastActualsConfirmed(): Promise<string | null> {
  const json = await request<{ data: { lastActualsConfirmed: string | null } }>(
    "/cycle-status/latest",
    "確定状況の取得に失敗しました",
  );
  return json.data.lastActualsConfirmed;
}

export async function fetchCycleStatus(year: number, month: number): Promise<CycleStatus> {
  const json = await request<{ data: CycleStatus }>(
    scoped(`/cycle-status?year=${year}&month=${month}`),
    "確定状況の取得に失敗しました",
  );
  return json.data;
}

/** 予実対比（確定状況に、科目別の予実と合計を足したもの） */
export type BudgetVariance = CycleStatus & {
  /** 余りの回し先の既定（予算配分の「貯蓄・投資」に入る科目） */
  transferTargetId: number | null;
  rows: BudgetVarianceRow[];
  summary: {
    revenue: { plan: number; actual: number };
    expense: { plan: number; actual: number };
    surplusTotal: number;
    overrunTotal: number;
  };
};

export async function fetchBudgetVariance(year: number, month: number): Promise<BudgetVariance> {
  const json = await request<{ data: BudgetVariance }>(
    scoped(`/budgets/variance?year=${year}&month=${month}`),
    "予実の取得に失敗しました",
  );
  return json.data;
}

/** 実績から推測した予算案（GET /budgets/estimate）。予算の月の前の 3 か月の実績と平均 */
export type BudgetEstimate = {
  year: number;
  month: number;
  /** 平均に使った月（古い順） */
  months: { year: number; month: number }[];
  rows: {
    accountId: number;
    accountCode: string;
    name: string;
    category: string;
    soleName: string | null;
    corporateName: string | null;
    /** months の順の各月の実績 */
    months: number[];
    /** 平均（円に丸め、0 未満にはしない） */
    average: number;
    /** その月に入っている予算（無ければ null） */
    budget: number | null;
  }[];
};

// 前月の予算が未確定（サイクルの初回）の月の予算案。保存しない計算なので、開くたびに取り直す
export async function fetchBudgetEstimate(year: number, month: number): Promise<BudgetEstimate> {
  const json = await request<{ data: BudgetEstimate }>(
    scoped(`/budgets/estimate?year=${year}&month=${month}`),
    "予算案の計算に失敗しました",
  );
  return json.data;
}

// 指定した月の予算を確定する。items が空なら、いま入っている予算のまま確定する
export async function confirmBudget(data: {
  year: number;
  month: number;
  items: { accountId: number; amount: number }[];
}): Promise<void> {
  await request(scoped("/budgets/confirm"), "確定に失敗しました", jsonInit("POST", data));
}

// 確定の解除（管理者だけ）
export async function unconfirmBudget(year: number, month: number): Promise<void> {
  const res = await apiFetch(scoped(`/budgets/confirm?year=${year}&month=${month}`), {
    method: "DELETE",
  });
  if (res.ok) return;
  if (res.status === 403) throw new Error("確定の解除は管理者だけができます。");
  const json = await res.json().catch(() => null);
  throw new Error(errorMessage(json, "解除に失敗しました"));
}

// 指定した月の実績を確定する（その月の予算が確定済みで、明細がそろっていること）。
// noChange は「当月末まで変動なし」を付けた口座・カード（月末まで届いていなくても、そろったものとして扱う）
export async function confirmActuals(
  year: number,
  month: number,
  noChange: { kind: ActualsSource["kind"]; id: number }[] = [],
): Promise<void> {
  await request(
    "/actuals/confirm",
    "確定に失敗しました",
    jsonInit("POST", { year, month, noChange }),
  );
}

// 実績の確定の解除（管理者だけ）
export async function unconfirmActuals(year: number, month: number): Promise<void> {
  const res = await apiFetch(`/actuals/confirm?year=${year}&month=${month}`, {
    method: "DELETE",
  });
  if (res.ok) return;
  if (res.status === 403) throw new Error("確定の解除は管理者だけができます。");
  const json = await res.json().catch(() => null);
  throw new Error(errorMessage(json, "解除に失敗しました"));
}

// 収入実績 × 予算配分ルールの割合による「適正金額」（予算表の補助表示）
export type AllocationGuideRow = {
  accountId: number;
  accountCode: string;
  month: number;
  amount: number;
};

export async function fetchAllocationGuide(year: number): Promise<AllocationGuideRow[]> {
  const json = await request<{ data?: AllocationGuideRow[] }>(
    scoped(`/budgets/allocation-guide?year=${year}`),
    "適正金額の取得に失敗しました",
  );
  return json.data ?? [];
}

// ── 変更履歴（予算・実績で同じ形）─────────────────────────────────────
export type HistorySort = "changedAt" | "account" | "amount";
export type HistoryQuery = {
  limit: number;
  offset: number;
  sort: HistorySort;
  order: "asc" | "desc";
};

export type ChangeHistoryRow = {
  historyId: number;
  /** 予算履歴は budgetId、実績履歴は recordId（削除済みは null） */
  targetId: number | null;
  action: "create" | "update" | "delete" | string;
  amount: number;
  changedAt: string;
  account: Account;
  period: { fiscalYear: number; month: number };
};

export type HistoryPage = { data: ChangeHistoryRow[]; total: number };

function historyParams(q: HistoryQuery): string {
  return `limit=${q.limit}&offset=${q.offset}&sort=${q.sort}&order=${q.order}`;
}

export async function fetchBudgetHistory(year: number, q: HistoryQuery): Promise<HistoryPage> {
  const json = await request<{
    data?: (Omit<ChangeHistoryRow, "targetId"> & { budgetId: number | null })[];
    total?: number;
  }>(scoped(`/budgets/history?year=${year}&${historyParams(q)}`), "履歴の取得に失敗しました");
  return {
    data: (json.data ?? []).map(({ budgetId, ...h }) => ({ ...h, targetId: budgetId })),
    total: json.total ?? 0,
  };
}

// ── 予算配分ルール（テナント別マスタ。web 版 予算管理の「設定」タブと同じ）──────
export const ALLOCATION_GROUPS = ["固定費", "生活費", "その他"] as const;
// 個人事業主モードの事業の予算の配分ルールは「生活費」の代わりに「変動費」
export const BUSINESS_ALLOCATION_GROUPS = ["固定費", "変動費", "その他"] as const;

export type AllocationRule = {
  id: number;
  key: string;
  label: string;
  group: string;
  minPercent: number;
  maxPercent: number | null;
  note: string | null;
  /** 科目名にこのどれかを含む科目をこのルールに入れる */
  keywords: string[];
  /** キーワードに当たらなかったこの区分の科目を受け取る（受け皿）。null = 受け皿ではない */
  fallbackCategory: string | null;
  sortOrder: number;
  /** このルールに入っている科目（自動の振り分け＋手動の割り当て） */
  accounts: AllocationMember[];
};

/** 配分ルールのメンバー科目。source: keyword / fallback = 自動、manual = 手で割り当て */
export type AllocationMember = {
  id: number;
  code: string;
  name: string;
  soleName: string | null;
  corporateName: string | null;
  category: string;
  source: "manual" | "keyword" | "fallback" | "none";
};

export type AllocationRuleInput = {
  key: string;
  label: string;
  group: string;
  minPercent: number;
  /** null = 上限なし */
  maxPercent: number | null;
  note: string | null;
  /** 省略時はサーバーの値を保つ */
  keywords?: string[];
};

// ── 学習ルール（摘要のキーワード → 科目。実績の画面の「設定」タブ）──────────────
export type RuleFlowSide = "ANY" | "IN" | "OUT";

export type CategoryRule = {
  id: number;
  /** 正規化したキーワード（前後の空白を除き、続く空白を 1 つにまとめ、英字は大文字） */
  keyword: string;
  /** 当てる明細の向き（ANY = 両方、IN = 入金、OUT = 出金） */
  flowSide: RuleFlowSide;
  priority: number;
  updatedAt: string;
  categoryAccount: {
    id: number;
    code: string;
    name: string;
    category: string;
    soleName: string | null;
    corporateName: string | null;
  };
  /** 事業利用（null = ルールは事業利用を決めない。true = 事業利用・按分、false = 事業利用なし） */
  businessUse: boolean | null;
  businessRatio: number | null;
};

/** 保存する行（id ありは変更、id なしは追加） */
export type CategoryRuleInput = {
  id?: number;
  keyword: string;
  /** 省略 = 今の設定のまま（新規は ANY） */
  flowSide?: RuleFlowSide;
  categoryAccountId: number;
  businessUse?: boolean | null;
  /** businessUse が true のときの按分（%）。省略すると 100% */
  businessRatio?: number | null;
};

export async function fetchCategoryRules(): Promise<CategoryRule[]> {
  const json = await request<{ data?: CategoryRule[] }>(
    "/ledger/category-rules",
    "学習ルールの取得に失敗しました",
  );
  return json.data ?? [];
}

export async function saveCategoryRules(
  items: CategoryRuleInput[],
  removedIds: number[],
): Promise<CategoryRule[]> {
  const json = await request<{ data?: CategoryRule[] }>(
    "/ledger/category-rules",
    "学習ルールの保存に失敗しました",
    jsonInit("PUT", { items, removedIds: removedIds.length ? removedIds : undefined }),
  );
  return json.data ?? [];
}

export async function fetchAllocationRules(): Promise<AllocationRule[]> {
  const json = await request<{ data?: AllocationRule[] }>(
    scoped("/allocation-rules"),
    "予算配分ルールの取得に失敗しました",
  );
  return json.data ?? [];
}

export async function saveAllocationRules(
  items: AllocationRuleInput[],
  removedKeys: string[],
): Promise<AllocationRule[]> {
  const json = await request<{ data?: AllocationRule[] }>(
    scoped("/allocation-rules"),
    "予算配分ルールの保存に失敗しました",
    jsonInit("PUT", { items, removedKeys: removedKeys.length ? removedKeys : undefined }),
  );
  return json.data ?? [];
}

// FP 推奨の既定ルールを取り込む（同じ key が既にある行はサーバー側で維持される）
export async function importDefaultAllocationRules(): Promise<{
  rules: AllocationRule[];
  created: number;
}> {
  const json = await request<{ data?: AllocationRule[]; created?: number }>(
    scoped("/allocation-rules/defaults"),
    "既定ルールの取り込みに失敗しました",
    { method: "POST" },
  );
  return { rules: json.data ?? [], created: json.created ?? 0 };
}

// ── 配分提案（GET /budgets/allocation-suggest。計算はサーバー側）──────────────
export type AllocationBasis = "manual" | "actual" | "budget";

export type AllocationSuggestion = {
  year: number;
  month: number;
  basis: AllocationBasis;
  basisAmount: number;
  /** 配分可能額（手入力は基準額と同じ。実績・予算は、どの目安にも入っていないローン等を控除した後） */
  available: number;
  items: {
    rule: {
      id: number;
      key: string;
      label: string;
      group: string;
      minPercent: number;
      maxPercent: number | null;
      sortOrder: number;
    };
    min: number;
    max: number | null;
    recommended: number;
    /** このルールに入っている自動反映（ローン返済など）の合計 */
    overlay: number;
    /** このルールの科目と、按分の重み・按分した推奨額・その月に入っている予算 */
    accounts: (AllocationMember & {
      weight: number;
      recommended: number;
      /** 自動反映を含む。null = 予算が未設定 */
      budget: number | null;
      /** その月の自動反映（ローン返済など） */
      overlay: number;
    })[];
  }[];
  totalRecommended: number;
  overRecommended: boolean;
  summary503020: { needs: number; wants: number; savings: number };
};

export async function fetchAllocationSuggestion(params: {
  year: number;
  month: number;
  basis: AllocationBasis;
  amount?: number;
}): Promise<AllocationSuggestion> {
  const amount = params.basis === "manual" ? `&amount=${params.amount ?? 0}` : "";
  const json = await request<{ data: AllocationSuggestion }>(
    scoped(
      `/budgets/allocation-suggest?year=${params.year}&month=${params.month}&basis=${params.basis}${amount}`,
    ),
    "配分提案の取得に失敗しました",
  );
  return json.data;
}

// 推奨額を、予算が未設定の科目へ反映する（POST /budgets/allocation-apply）
export async function applyAllocationToBudget(
  year: number,
  items: { accountId: number; month: number; amount: number }[],
): Promise<{ applied: number; skipped: number }> {
  // 予算が入っている科目は書き換えない（サーバー側でも飛ばす）
  const json = await request<{ data: { applied: number; skipped: number } }>(
    scoped("/budgets/allocation-apply"),
    "予算への反映に失敗しました",
    jsonInit("POST", { year, items, onlyUnset: true }),
  );
  return json.data;
}

// ── 銀行口座 ──────────────────────────────────────────────────────────
export type BankAccount = {
  id: number;
  name: string;
  bankName: string;
  branchName: string | null;
  accountType: string;
  accountNumber: string | null;
  lastFour: string | null;
  note: string | null;
  account: { id: number; code: string; name: string } | null;
  /** 明細合計 + 差額（web/src/lib/ledger/bank-balance.ts の定義） */
  balance: number;
  /** 明細の増減合計だけの残高 */
  transactionSum: number;
  /** 明細に現れない差額（期首残高相当） */
  balanceAdjustment: number;
  /** 差額を確かめて保存した日時（0 円のままでも）。あれば「差額を入力」の案内を出さない */
  balanceCheckedAt?: string | null;
  /** 明細を最後に登録した日時。明細が無ければ口座の登録日時 */
  lastUpdatedAt: string | null;
  /** 明細上の最新の取引日 */
  lastTransactionDate: string | null;
  _count: { transactions: number };
  /** 事業利用（個人事業主モードで表示・集計する。入ってくる明細も事業利用で入る） */
  businessUse?: boolean;
};

export async function fetchBankAccounts(): Promise<BankAccount[]> {
  const json = await request<{ data?: BankAccount[] }>(
    scoped("/bank-accounts"),
    "銀行口座の取得に失敗しました",
  );
  return json.data ?? [];
}

export type BankAccountInput = {
  name: string;
  bankName: string;
  branchName?: string;
  accountType?: string;
  accountNumber?: string;
  lastFour?: string;
  accountCode?: string;
  note?: string;
  businessUse?: boolean;
};

export async function postBankAccount(data: BankAccountInput): Promise<void> {
  await request("/bank-accounts", "口座の登録に失敗しました", jsonInit("POST", data));
}

export async function patchBankAccount(
  id: number,
  data: {
    name: string;
    bankName: string;
    lastFour: string;
    accountCode: string;
    note: string;
    balanceAdjustment: number;
    businessUse?: boolean;
  },
): Promise<void> {
  await request(`/bank-accounts/${id}`, "口座の更新に失敗しました", jsonInit("PATCH", data));
}

export async function deleteBankAccount(id: number): Promise<void> {
  await request(`/bank-accounts/${id}`, "口座の削除に失敗しました", { method: "DELETE" });
}

// ── 入出金明細 ────────────────────────────────────────────────────────
export type BankTransaction = {
  id: number;
  date: string;
  description: string;
  amount: number;
  balance: number | null;
  accountId: number;
  source: "MANUAL" | "CSV" | "SYNC";
  /** 付けた収入・支出の科目（未割り当ては null）。科目が付いた明細がそのまま実績 */
  categoryAccountId: number | null;
  categoryAccount: { id: number; code: string; name: string } | null;
  /** 口座間振替の対。値があると科目を付けず、実績に入らない */
  transferGroupId: string | null;
  /** デビット・プリペイド・電子マネーへのチャージ先。値があると科目を付けず、実績に入らない */
  chargeToAccountId: number | null;
  chargeToAccount: { id: number; name: string } | null;
  /** チャージ先の明細と対になっていれば値が入る */
  chargeGroupId: string | null;
  /** 明細分け（通販の注文）に紐付いていれば、その注文の要約。商品ごとの行が実績になる */
  shopCharge?: ShopChargeSummary | null;
} & BusinessFields;

/** 明細に紐付いた明細分け（通販の注文）の要約 */
export type ShopChargeSummary = {
  id: number;
  orderNo: string;
  shopName: string;
  itemCount: number;
  uncategorizedCount: number;
};

export async function fetchBankTransactions(accountId: number): Promise<BankTransaction[]> {
  const json = await request<{ data?: BankTransaction[] }>(
    `/bank-accounts/${accountId}/transactions`,
    "入出金明細の取得に失敗しました",
  );
  return (json.data ?? []).map((t) => withBusiness({ ...t, amount: Number(t.amount) }));
}

// 手動登録（収入は正、支出は負の金額）
export async function postBankTransaction(
  accountId: number,
  /** categoryAccountId を省くと学習ルールで科目を決める（付けた明細はそのまま実績） */
  data: {
    date: string;
    description: string;
    amount: number;
    categoryAccountId?: number;
    businessUse?: boolean;
    businessRatio?: number | null;
  },
): Promise<void> {
  await request(
    `/bank-accounts/${accountId}/transactions`,
    "登録に失敗しました",
    jsonInit("POST", data),
  );
}

// 振替の明細を消すと相手口座の明細も一緒に消える（サーバー側）
export async function deleteBankTransaction(accountId: number, txnId: number): Promise<void> {
  await request(`/bank-accounts/${accountId}/transactions?txnId=${txnId}`, "削除に失敗しました", {
    method: "DELETE",
  });
}

// チャージの指定・解除。pairTxnId を渡すとチャージ先に入った明細と対にする
export async function setBankTransactionCharge(
  txnId: number,
  chargeToAccountId: number | null,
  pairTxnId: number | null = null,
): Promise<void> {
  await request(
    `/bank-transactions/${txnId}/charge`,
    "変更に失敗しました",
    jsonInit("PATCH", { chargeToAccountId, pairTxnId }),
  );
}

// ── 振替の解除（同じ日・同じ金額の組は自動で振替になる）───────────────────
export async function unlinkBankTransfer(transferGroupId: string): Promise<void> {
  await request(
    `/bank-transfers/link?transferGroupId=${encodeURIComponent(transferGroupId)}`,
    "解除に失敗しました",
    { method: "DELETE" },
  );
}

// チャージ先の履歴から対になる明細の候補（銀行・カードのチャージ指定で共通）
export type ChargeCandidate = {
  id: number;
  date: string;
  description: string;
  amount: number;
  categoryAccount: { id: number; code: string; name: string } | null;
  dayGap: number;
  amountMatch: boolean;
  incoming: boolean;
};

export async function fetchChargeCandidates(params: {
  targetAccountId: number;
  amount: number;
  date: string;
}): Promise<ChargeCandidate[]> {
  const q = new URLSearchParams({
    targetAccountId: String(params.targetAccountId),
    amount: String(params.amount),
    date: params.date.slice(0, 10),
  });
  const json = await request<{ data?: ChargeCandidate[] }>(
    `/charge-links/candidates?${q}`,
    "候補の取得に失敗しました",
  );
  return json.data ?? [];
}

// ── カード・電子マネー ────────────────────────────────────────────────
// web 版 /card-transactions と同じ LinkedAccount（CREDIT_CARD / DEBIT_CARD / PREPAID_CARD / E_MONEY）
export type LinkedAccount = {
  id: number;
  name: string;
  type: "CREDIT_CARD" | "DEBIT_CARD" | "PREPAID_CARD" | "E_MONEY";
  institution: string;
  lastFour: string | null;
  note?: string | null;
  account?: { id: number; code: string; name: string } | null;
  /** このカードをチャージ先に指定している明細の件数（種別をクレジットへ戻すときの警告に使う） */
  chargeSourceCount?: number;
  /** 事業利用（個人事業主モードで表示・集計する。入ってくる明細も事業利用で入る） */
  businessUse?: boolean;
};

export async function fetchLinkedAccounts(): Promise<LinkedAccount[]> {
  const json = await request<{ data?: LinkedAccount[] }>(
    scoped("/linked-accounts"),
    "カード・電子マネーの取得に失敗しました",
  );
  return json.data ?? [];
}

export type LinkedAccountInput = {
  name: string;
  type: LinkedAccount["type"];
  institution: string;
  lastFour?: string;
  accountCode?: string;
  note?: string;
  businessUse?: boolean;
};

export async function postLinkedAccount(data: LinkedAccountInput): Promise<LinkedAccount> {
  const json = await request<{ data: LinkedAccount }>(
    "/linked-accounts",
    "保存に失敗しました",
    jsonInit("POST", data),
  );
  return json.data;
}

// 編集時の空文字は「未設定に戻す」
export async function patchLinkedAccount(id: number, data: LinkedAccountInput): Promise<void> {
  await request(`/linked-accounts/${id}`, "保存に失敗しました", jsonInit("PATCH", data));
}

export async function deleteLinkedAccount(id: number): Promise<void> {
  await request(`/linked-accounts/${id}`, "削除に失敗しました", { method: "DELETE" });
}

// ── 明細管理（通販の明細分け）──────────────────────────────────────────
// web 版 /shop-accounts と同じ ShopAccount（種類は shared/shop-account-type.ts）
export type ShopAccount = {
  id: number;
  name: string;
  type: "AMAZON" | "YODOBASHI" | "RAKUTEN" | "OTHER";
  matchKeywords: string[];
  excludeKeywords: string[];
  paymentCardIds: number[];
  paymentBankIds: number[];
  statementUrl: string | null;
  businessUse: boolean;
  note: string | null;
  /** 取り込んだ請求・カード／銀行の明細に紐付いていない請求・科目の付いていない商品の件数 */
  chargeCount: number;
  unlinkedCount: number;
  uncategorizedCount: number;
  lastImportedAt: string | null;
};

export async function fetchShopAccounts(): Promise<ShopAccount[]> {
  const json = await request<{ data?: ShopAccount[] }>(
    scoped("/shop-accounts"),
    "明細分けの取得に失敗しました",
  );
  return json.data ?? [];
}

export type ShopAccountInput = {
  name: string;
  type: ShopAccount["type"];
  matchKeywords: string[];
  excludeKeywords: string[];
  paymentCardIds: number[];
  paymentBankIds: number[];
  businessUse: boolean;
  /** 空文字は「既定に戻す・消す」（編集のときだけ送る） */
  statementUrl?: string;
  note?: string;
};

export async function postShopAccount(data: ShopAccountInput): Promise<void> {
  await request("/shop-accounts", "保存に失敗しました", jsonInit("POST", data));
}

export async function patchShopAccount(id: number, data: ShopAccountInput): Promise<void> {
  await request(`/shop-accounts/${id}`, "保存に失敗しました", jsonInit("PATCH", data));
}

export async function deleteShopAccount(id: number): Promise<void> {
  await request(`/shop-accounts/${id}`, "削除に失敗しました", { method: "DELETE" });
}

// 明細分けの注文（請求）。web 版の実績管理の履歴（出どころ: 明細分け）と同じ GET /api/shop-orders
export type ShopOrderItem = {
  id: number;
  name: string;
  quantity: number;
  amount: number;
  /** 明細に紐付いていれば、明細の金額に合わせて割り振った額 */
  allocatedAmount: number | null;
  categoryAccountId: number | null;
  categoryAccount: { id: number; code: string; name: string } | null;
  businessUse: boolean;
  businessRatio: number | null;
};

export type ShopOrder = {
  id: number;
  shopAccount: { id: number; name: string; type: string };
  orderNo: string;
  date: string;
  amount: number;
  sellerName: string | null;
  linkedBy: "AUTO" | "MANUAL" | null;
  entry: {
    id: number;
    kind: "BANK" | "CARD" | "CASH";
    date: string | null;
    description: string | null;
    /** +入金 / −出金 */
    amount: number;
    sourceName: string;
  } | null;
  items: ShopOrderItem[];
  uncategorizedCount: number;
};

export type ShopOrderStatus = "all" | "unlinked" | "uncategorized";

export async function fetchShopOrders(opts: {
  shopAccountId: number | null;
  status: ShopOrderStatus;
  q?: string;
  limit: number;
  offset: number;
}): Promise<{ data: ShopOrder[]; total: number }> {
  const params = new URLSearchParams({
    status: opts.status,
    limit: String(opts.limit),
    offset: String(opts.offset),
  });
  if (opts.shopAccountId) params.set("shopAccountId", String(opts.shopAccountId));
  if (opts.q) params.set("q", opts.q);
  const json = await request<{ data?: ShopOrder[]; total?: number }>(
    `/shop-orders?${params}`,
    "注文の取得に失敗しました",
  );
  return { data: json.data ?? [], total: json.total ?? 0 };
}

export type ShopOrderCandidate = {
  id: number;
  kind: "BANK" | "CARD";
  date: string;
  description: string;
  amount: number;
  sourceName: string;
  categoryAccount: { id: number; code: string; name: string } | null;
  dayGap: number;
  amountGap: number;
  keywordMatch: boolean;
};

export async function fetchShopOrderCandidates(id: number): Promise<ShopOrderCandidate[]> {
  const json = await request<{ data?: ShopOrderCandidate[] }>(
    `/shop-orders/${id}/candidates`,
    "候補の取得に失敗しました",
  );
  return json.data ?? [];
}

export async function linkShopOrder(id: number, entryId: number): Promise<void> {
  await request(`/shop-orders/${id}/link`, "紐付けに失敗しました", jsonInit("POST", { entryId }));
}

export async function unlinkShopOrder(id: number): Promise<void> {
  await request(`/shop-orders/${id}/link`, "紐付けを外せませんでした", { method: "DELETE" });
}

export async function deleteShopOrder(id: number): Promise<void> {
  await request(`/shop-orders/${id}`, "削除に失敗しました", { method: "DELETE" });
}

/** 商品の科目・事業利用を変える。科目を選んだときは商品名で学習する */
export async function patchShopOrderItem(
  id: number,
  change: {
    categoryAccountId?: number | null;
    businessUse?: boolean;
    businessRatio?: number | null;
  },
): Promise<void> {
  await request(
    `/shop-orders/items/${id}`,
    "保存に失敗しました",
    jsonInit("PATCH", { ...change, ...(change.categoryAccountId ? { learn: true } : {}) }),
  );
}

export async function autoLinkShopOrders(shopAccountId: number | null): Promise<number> {
  const json = await request<{ linked?: number }>(
    "/shop-orders/auto-link",
    "自動の紐付けに失敗しました",
    jsonInit("POST", shopAccountId ? { shopAccountId } : {}),
  );
  return json.linked ?? 0;
}

export type CardTransaction = {
  id: number;
  /** 明細のカード（すべてのカードの履歴では行ごとに違う） */
  accountId: number;
  date: string;
  description: string;
  /** +利用（支出） / -返金 */
  amount: number;
  source: "MANUAL" | "CSV" | "SYNC";
  categoryAccountId: number | null;
  categoryAccount: { id: number; code: string; name: string } | null;
  /** 他カード・電子マネーへのチャージ先。値があれば科目を付けず、実績に入らない */
  transferToAccountId: number | null;
  transferToAccount: { id: number; name: string } | null;
  /**
   * チャージ元とチャージ先の明細を対にする識別子。transferToAccountId が無いのにこれだけ持つ行は
   * 「チャージ先に入った入金側」で、こちらも収入として計上しない
   */
  chargeGroupId: string | null;
  /** 明細分け（通販の注文）に紐付いていれば、その注文の要約。商品ごとの行が実績になる */
  shopCharge?: ShopChargeSummary | null;
} & BusinessFields;

export async function fetchCardTransactions(accountId: number): Promise<CardTransaction[]> {
  const json = await request<{ data?: CardTransaction[] }>(
    `/linked-accounts/${accountId}/transactions`,
    "利用明細の取得に失敗しました",
  );
  return (json.data ?? []).map((t) => withBusiness({ ...t, amount: Number(t.amount) }));
}

// 利用は正、返金は負の金額で登録する（web 版の手動登録と同じ符号）
export async function postCardTransaction(
  accountId: number,
  /** categoryAccountId を省くと学習ルールで科目を決める（付けた明細はそのまま実績） */
  data: {
    date: string;
    description: string;
    amount: number;
    categoryAccountId?: number;
    businessUse?: boolean;
    businessRatio?: number | null;
  },
): Promise<void> {
  await request(
    `/linked-accounts/${accountId}/transactions`,
    "利用明細の登録に失敗しました",
    jsonInit("POST", data),
  );
}

export async function deleteCardTransaction(accountId: number, txnId: number): Promise<void> {
  await request(
    `/linked-accounts/${accountId}/transactions?txnId=${txnId}`,
    "利用明細の削除に失敗しました",
    { method: "DELETE" },
  );
}

// チャージ（他カード・電子マネーへの資金移動）の指定・解除。pairTxnId でチャージ先の明細と対にする
export async function setCardTransactionCharge(
  txnId: number,
  transferToAccountId: number | null,
  pairTxnId: number | null = null,
): Promise<void> {
  await request(
    `/card-transactions/${txnId}/transfer`,
    "変更に失敗しました",
    jsonInit("PATCH", { transferToAccountId, pairTxnId }),
  );
}

// カードの固定決済（毎月このカードで決済されるサブスク等）。銀行口座は持たない
export type CardRecurringPayment = {
  id: number;
  accountId: number;
  label: string;
  amount: number;
  day: number;
  categoryAccountId: number | null;
};

/** accountId が null なら全カード分 */
export async function fetchCardRecurringPayments(
  accountId: number | null,
): Promise<CardRecurringPayment[]> {
  const json = await request<{ data?: CardRecurringPayment[] }>(
    `/card-recurring-payments${accountId !== null ? `?accountId=${accountId}` : ""}`,
    "固定決済の取得に失敗しました",
  );
  return (json.data ?? []).map((r) => ({ ...r, amount: Number(r.amount) }));
}

export async function postCardRecurringPayment(data: {
  accountId: number;
  label: string;
  day: number;
  amount: number;
  categoryAccountId: number | null;
}): Promise<void> {
  await request("/card-recurring-payments", "登録に失敗しました", jsonInit("POST", data));
}

export async function patchCardRecurringPayment(
  id: number,
  data: { day: number; amount: number },
): Promise<void> {
  await request(
    `/card-recurring-payments/${id}`,
    "書き換えに失敗しました",
    jsonInit("PATCH", data),
  );
}

export async function deleteCardRecurringPayment(id: number): Promise<void> {
  await request(`/card-recurring-payments/${id}`, "解除に失敗しました", { method: "DELETE" });
}

// 取込時に自動でチャージ扱いにするルール（確認と削除のみ。web 版と同じ）
export type CardTransferRule = {
  id: number;
  accountId: number;
  keyword: string;
  transferToAccountId: number;
  account: { id: number; name: string };
  transferToAccount: { id: number; name: string };
};

/** accountId が null なら全カード分 */
export async function fetchCardTransferRules(
  accountId: number | null,
): Promise<CardTransferRule[]> {
  const json = await request<{ data?: CardTransferRule[] }>(
    `/card-transfer-rules${accountId !== null ? `?accountId=${accountId}` : ""}`,
    "ルールの取得に失敗しました",
  );
  return json.data ?? [];
}

export async function deleteCardTransferRule(id: number): Promise<void> {
  await request(`/card-transfer-rules?id=${id}`, "ルールの削除に失敗しました", {
    method: "DELETE",
  });
}

// カードごとの毎月の引き落としと固定決済（GET /linked-accounts/flow。一覧でカードごとに並べる）
export type CardFlowResponse = {
  transfers: {
    id: number;
    from: string | null;
    linkedAccountId: number | null;
    linkedAccountName: string | null;
    amount: number;
    channel: string;
    channelLabel: string;
    label: string | null;
    day: number;
    note: string | null;
  }[];
  recurring: {
    id: number;
    accountId: number;
    accountName: string;
    label: string;
    amount: number;
    day: number;
  }[];
};

// カード・電子マネー管理のサマリ「利用額の推移」（web 版 GET /api/linked-accounts/usage-trend）
export type CardUsageTrend = {
  months: string[];
  currentKey: string;
  total: number[];
  cards: { id: number; name: string; values: number[] }[];
};

export async function fetchCardUsageTrend(): Promise<CardUsageTrend> {
  return request<CardUsageTrend>(
    scoped("/linked-accounts/usage-trend"),
    "利用額の推移の取得に失敗しました",
  );
}

export async function fetchCardFlow(): Promise<CardFlowResponse> {
  const json = await request<Partial<CardFlowResponse>>(
    "/linked-accounts/flow",
    "毎月の入出金の取得に失敗しました",
  );
  return {
    transfers: (json.transfers ?? []).map((t) => ({ ...t, amount: Number(t.amount) })),
    recurring: (json.recurring ?? []).map((r) => ({ ...r, amount: Number(r.amount) })),
  };
}

// ── 科目の紐付け（銀行 / カード共通）────────────────────────────
// エンドポイントは web 版と同じ PATCH /{bank|card}-transactions/{id}/categorize。
// 科目を付けた明細がそのまま実績になる（転記の操作は無い）。
export type TxnKind = "bank" | "card";

/**
 * 明細に科目を付ける（null で未割り当てに戻す）。web 版と同じく、付けたときは摘要を学習し、
 * 同じ摘要で未割り当ての明細にも同じ科目を付ける（その件数を返す）。
 */
export async function categorizeTransaction(
  kind: TxnKind,
  txnId: number,
  categoryAccountId: number | null,
): Promise<{ updatedSiblingCount: number }> {
  const json = await request<{ updatedSiblingCount?: number }>(
    `/${kind}-transactions/${txnId}/categorize`,
    "科目の設定に失敗しました",
    jsonInit("PATCH", { categoryAccountId, learn: categoryAccountId !== null }),
  );
  return { updatedSiblingCount: json?.updatedSiblingCount ?? 0 };
}

// ── 実績管理の「履歴」の明細（GET /ledger/history。web 版と同じ）──────────────
// 新しい順に limit 件ずつ。状態（全件・未割り当て・実績）・科目・事業利用のみ・期間・摘要・金額で絞り込み、
// total は絞り込み後の件数。
// 行の形は種別ごとの一覧（fetchCashEntries / fetchBankTransactions / fetchCardTransactions）と同じ。
export type LedgerHistoryStatus = "all" | "unassigned" | "actual";
/**
 * 期間（YYYY-MM-DD）・摘要（部分一致。全角・半角を問わない）・金額（入金・出金を問わず絶対値）の絞り込み。
 * 空の項目は指定なし
 */
export type LedgerHistoryRange = {
  dateFrom: string;
  dateTo: string;
  q: string;
  amountMin: string;
  amountMax: string;
};
export type LedgerHistoryQuery = {
  kind: "CASH" | "BANK" | "CARD";
  /** 銀行の口座かカード（null = その種別のすべて） */
  accountId: number | null;
  status: LedgerHistoryStatus;
  categoryAccountId: number | null;
  businessOnly: boolean;
  range?: LedgerHistoryRange;
  offset: number;
  limit: number;
};

export async function fetchLedgerHistory<T extends { amount: unknown }>(
  q: LedgerHistoryQuery,
): Promise<{ data: (T & BusinessFields)[]; total: number }> {
  const params = [
    `kind=${q.kind}`,
    `status=${q.status}`,
    `limit=${q.limit}`,
    `offset=${q.offset}`,
    ...(q.accountId !== null && q.kind !== "CASH" ? [`accountId=${q.accountId}`] : []),
    ...(q.categoryAccountId !== null ? [`categoryAccountId=${q.categoryAccountId}`] : []),
    ...(q.businessOnly ? ["businessOnly=1"] : []),
    ...Object.entries(q.range ?? {})
      .filter(([, v]) => v.trim() !== "")
      .map(([k, v]) => `${k}=${encodeURIComponent(v.trim())}`),
  ].join("&");
  const json = await request<{ data?: T[]; total?: number }>(
    `/ledger/history?${params}`,
    "履歴の取得に失敗しました",
  );
  return {
    // 行の形は呼び出し側の型（T）。金額と按分だけ数値に直す
    data: (json.data ?? []).map(
      (r) =>
        withBusiness({ ...(r as T & Partial<BusinessFields>), amount: Number(r.amount) }) as T &
          BusinessFields,
    ),
    total: json.total ?? 0,
  };
}

// ── 未割り当ての明細とまとめての処理（実績の確定タブ。web 版と同じ）──────────
export type UnassignedEntry = {
  id: number;
  kind: "CASH" | "BANK" | "CARD";
  date: string;
  description: string;
  /** +入金 / −出金 */
  amount: number;
  sourceName: string;
  /** 付いている科目（未割り当ては null。割り当て済みも表示するときに値が入る） */
  categoryAccountId: number | null;
  categoryAccount: { id: number; code: string; name: string; category: string } | null;
  /** 事業の分の実績の金額（科目の向き。事業利用でなければ 0） */
  businessAmount: number;
} & BusinessFields;

/** その月の未割り当て（科目が付いていない）明細。残っている間は実績を確定できない */
export async function fetchUnassignedEntries(
  year: number,
  month: number,
  /** true なら科目の付いた明細も返す（付けた科目・事業利用を見直すため） */
  includeAssigned = false,
): Promise<{
  data: UnassignedEntry[];
  unassignedCount: number;
  /** 未割り当てのうち、明細分けの科目の無い商品の件数（一覧には出さない） */
  shopItemCount: number;
  truncated: boolean;
}> {
  const json = await request<{
    data?: UnassignedEntry[];
    unassignedCount?: number;
    shopItemCount?: number;
    truncated?: boolean;
  }>(
    `/ledger/unassigned?year=${year}&month=${month}${includeAssigned ? "&includeAssigned=1" : ""}`,
    "未割り当ての明細の取得に失敗しました",
  );
  const data = (json.data ?? []).map(withBusiness);
  return {
    data,
    unassignedCount: json.unassignedCount ?? data.length,
    shopItemCount: json.shopItemCount ?? 0,
    truncated: json.truncated ?? false,
  };
}

const ENTRY_CATEGORIZE_PATH: Record<UnassignedEntry["kind"], (id: number) => string> = {
  CASH: (id) => `/actuals/${id}/categorize`,
  BANK: (id) => `/bank-transactions/${id}/categorize`,
  CARD: (id) => `/card-transactions/${id}/categorize`,
};

export type EntryChange = {
  categoryAccountId?: number;
  businessUse?: boolean;
  /** null = 科目の事業利用按分の割合（無ければ 100%） */
  businessRatio?: number | null;
};

/**
 * 明細（現金・銀行・カード）の科目・事業利用を変える。学習ルールにも覚え、
 * 科目を付けたときは同じ摘要の未割り当ての明細にも付ける（web 版と同じ）
 */
export async function categorizeEntry(
  kind: UnassignedEntry["kind"],
  id: number,
  change: EntryChange,
): Promise<{ updatedSiblingCount: number }> {
  const json = await request<{ updatedSiblingCount?: number }>(
    ENTRY_CATEGORIZE_PATH[kind](id),
    "変更に失敗しました",
    jsonInit("PATCH", { ...change, learn: true }),
  );
  return { updatedSiblingCount: json?.updatedSiblingCount ?? 0 };
}

/** その月のその科目の明細をまとめて事業利用にする（確定済みの月の明細は変えず、件数を返す） */
export async function setMonthBusinessUse(data: {
  year: number;
  month: number;
  categoryAccountId: number;
  businessRatio: number | null;
}): Promise<{ updated: number; locked: number }> {
  const json = await request<{ data: { updated: number; locked: number } }>(
    "/ledger/business",
    "まとめての変更に失敗しました",
    jsonInit("PATCH", { ...data, businessUse: true }),
  );
  return json.data;
}

export type AutoProcessResult = {
  categorized: number;
  /** 未割り当てに戻した件数（reset のときだけ） */
  cleared: number;
  /** カード代金の引き落としにした件数 */
  settled: number;
  offsetPairs: number;
  lockedSkipped: number;
};

/**
 * まとめて自動処理（学習ルールで科目を付け、同じ日・同じ金額の組を振替・チャージにする）。
 * reset=true は「科目を付け直す」（付いている科目も付け直し、ルールに当たらなければ未割り当てに戻す）
 */
export async function autoProcessEntries(reset = false): Promise<AutoProcessResult> {
  const json = await request<{ data: AutoProcessResult }>(
    `/ledger/auto-process?reset=${reset ? 1 : 0}`,
    "自動処理に失敗しました",
    { method: "POST" },
  );
  return json.data;
}

// ── 資金移動ルール（固定の入出金。毎月の予定）────────────────────────────
// 向きは fromAccountId / toAccountId で表す（from あり＝その口座からの出金、to あり＝その口座への入金）
export type Transfer = {
  id: number;
  label: string | null;
  channel: string;
  kind: string;
  day: number;
  amount: number;
  note: string | null;
  fromAccountId: number | null;
  toAccountId: number | null;
  fromAccount: { id: number; name: string; bankName: string } | null;
  toAccount: { id: number; name: string; bankName: string } | null;
  linkedAccountId: number | null;
  linkedAccount: { id: number; name: string; type: string; institution: string } | null;
};

export async function fetchTransfers(): Promise<Transfer[]> {
  const json = await request<{ data?: Transfer[] }>(
    "/transfers",
    "固定の入出金の取得に失敗しました",
  );
  return (json.data ?? []).map((t) => ({ ...t, amount: Number(t.amount) }));
}

export type TransferInput = {
  fromAccountId: number | null;
  toAccountId: number | null;
  label: string | null;
  channel: string;
  day: number;
  amount: number;
  note?: string | null;
  kind?: "AUTO" | "MANUAL";
  linkedAccountId?: number | null;
};

export async function postTransfer(data: TransferInput): Promise<void> {
  await request("/transfers", "追加に失敗しました", jsonInit("POST", { kind: "AUTO", ...data }));
}

export async function patchTransfer(
  id: number,
  data: Partial<Pick<TransferInput, "day" | "amount" | "label">>,
): Promise<void> {
  await request(`/transfers/${id}`, "更新に失敗しました", jsonInit("PATCH", data));
}

export async function deleteTransfer(id: number): Promise<void> {
  await request(`/transfers/${id}`, "削除に失敗しました", { method: "DELETE" });
}

// ── 借入金 ────────────────────────────────────────────────────────────
// 型は web と共有する（shared/loan-schedule.ts。金利変更履歴・返済履歴を含む）
export type { Loan };

export async function fetchLoans(): Promise<Loan[]> {
  const json = await request<{ data?: Loan[] }>(scoped("/loans"), "借入金の取得に失敗しました");
  return json.data ?? [];
}

// 年利率は小数（0.03 = 3%）で送る（web 版と同じ）
export async function postLoan(data: {
  lenderName: string;
  amount: number;
  interestRate: number;
  borrowedOn: string;
  repaymentDate: string;
  note?: string;
  loanType: string;
  linkedAccountCode?: string;
  /** 事業利用（個人事業主モードで表示・集計する） */
  businessUse?: boolean;
  monthlyPayment?: number;
  residualValue?: number;
  /** 返済の引き落とし口座と日（入れると資金繰りに自動で並ぶ） */
  debitBankAccountId?: number | null;
  debitDay?: number | null;
  /** この借入で買った資産（その場で作るか、ローンの無い既存の資産にひも付ける） */
  asset?:
    | {
        mode: "new";
        name: string;
        category: PersonalAssetCategory;
        acquiredOn?: string;
        acquisitionCost?: number;
        currentValue: number;
      }
    | { mode: "link"; assetId: number };
}): Promise<void> {
  await request("/loans", "借入金の登録に失敗しました", jsonInit("POST", data));
}

// 借入条件の編集（借入額・借入日・金利・支払い完了年月・月々の返済額・残価・予算連携先・資産）
export async function patchLoan(
  id: number,
  data: {
    amount?: number;
    borrowedOn?: string;
    interestRate?: number;
    repaymentDate: string;
    monthlyPayment: number | null;
    residualValue: number | null;
    linkedAccountCode: string | null;
    /** この借入で買った資産（null で外す） */
    assetId?: number | null;
    /** 返済の引き落とし口座と日（null で外す） */
    debitBankAccountId?: number | null;
    debitDay?: number | null;
    businessUse?: boolean;
  },
): Promise<void> {
  await request(`/loans/${id}`, "借入金の更新に失敗しました", jsonInit("PATCH", data));
}

export async function repayLoan(
  id: number,
  data: { repaidOn: string; principal: number; interest: number },
): Promise<void> {
  await request(`/loans/${id}/repay`, "返済の登録に失敗しました", jsonInit("POST", data));
}

// 金利変更の登録。最新の変更なら現在金利も更新され、月々の返済額は実額が入力されたときだけ反映される
export async function postLoanRateChange(
  id: number,
  data: { effectiveOn: string; interestRate: number; monthlyPayment: number | null; note?: string },
): Promise<void> {
  await request(
    `/loans/${id}/interest-rates`,
    "金利変更の登録に失敗しました",
    jsonInit("POST", data),
  );
}

// 金利改定後の実額（金融機関の通知額）を後から入力する
export async function patchLoanRateChange(
  id: number,
  changeId: number,
  monthlyPayment: number,
): Promise<void> {
  await request(
    `/loans/${id}/interest-rates/${changeId}`,
    "返済額の反映に失敗しました",
    jsonInit("PATCH", { monthlyPayment }),
  );
}

// ── 実物資産（土地・建物・車・金など）──────────────────────────────
/** 価値の変わり方の設定（資産・内訳で共通。shared/asset-valuation.ts） */
export type ValuationSettingsFields = {
  valuationMethod: ValuationMethod;
  /** 年率（%）。rate は増減率、declining は下落率 */
  valuationRate: number | string | null;
  usefulLifeYears: number | null;
  buildingStructure: BuildingStructure | null;
};

/** 見積もりの情報（サーバー計算） */
type ValuationInfo = {
  /** 今日の時点の評価額の見積もり */
  estimatedValue: number | null;
  trend: ValueTrend;
  /** 最後に評価額を入れた日（YYYY-MM-DD） */
  lastValuedOn: string | null;
};

/** 実物資産の内訳（住宅ローン 1 本で買った土地と建物など） */
export type PersonalAssetPart = ValuationSettingsFields &
  ValuationInfo & {
    id: number;
    name: string;
    category: PersonalAssetCategory;
    acquisitionCost: number | string | null;
    currentValue: number | string;
    ruleLabel: string;
  };

export type PersonalAsset = ValuationSettingsFields &
  ValuationInfo & {
    id: number;
    name: string;
    category: PersonalAssetCategory;
    acquiredOn: string | null;
    acquisitionCost: number | string | null;
    currentValue: number | string;
    /** 純資産に評価額を計上するか。false = 負債のみ反映（ローンの諸費用等） */
    countAsAsset: boolean;
    note: string | null;
    /** 事業利用（個人事業主モードで表示・集計する） */
    businessUse?: boolean;
    linkedAccountId: number | null;
    debtStartOn: string | null; // 支払い開始年月
    debtPayoffDue: string | null; // 負債解消（完済）予定年月
    debtInitialAmount: number | string | null; // 当初負債額
    /** 年利（小数。0.0081 = 0.810%） */
    debtInterestRate: number | string | null;
    /** 残価設定ローンの据置額（最終回に一括支払い）。null / 0 = 通常ローン */
    debtResidualValue: number | string | null;
    debtMonthly: number | null; // 月額（サーバー計算）
    debtRemaining: number | null; // 現在の負債残高（サーバー計算）
    debtRemainingMonths: number | null; // 残り支払い回数（サーバー計算）
    /** ひも付いた借入（借入金の画面で入力する）。無ければ null */
    loanId: number | null;
    loanLenderName: string | null;
    /** 価値の変わり方の説明（内訳がある資産は null） */
    ruleLabel: string | null;
    /** 内訳。無ければ空 */
    parts: PersonalAssetPart[];
    createdAt: string;
    updatedAt: string;
  };

/** 内訳の入力。id があれば既存の内訳を直す */
export type PersonalAssetPartInput = {
  id?: number;
  name: string;
  category: PersonalAssetCategory;
  acquisitionCost: number | null;
  currentValue: number;
  valuationMethod?: ValuationMethod;
  valuationRate?: number | null;
  usefulLifeYears?: number | null;
  buildingStructure?: BuildingStructure | null;
};

/** 評価額の推移（GET /personal-assets/trend。月末ごと。持っていない月は null） */
export type AssetTrendSeries = {
  id: number;
  name: string;
  category: PersonalAssetCategory;
  series: (number | null)[];
};
export type AssetTrend = {
  months: string[];
  currentKey: string;
  /** 資産計上の資産の合計 */
  total: (number | null)[];
  assets: (AssetTrendSeries & {
    countAsAsset: boolean;
    estimatedValue: number | null;
    parts: AssetTrendSeries[];
  })[];
};

export async function fetchAssetTrend(): Promise<AssetTrend> {
  const json = await request<{ data: AssetTrend }>(
    scoped("/personal-assets/trend"),
    "評価額の推移の取得に失敗しました",
  );
  return json.data;
}

export async function fetchPersonalAssets(): Promise<PersonalAsset[]> {
  const json = await request<{ data?: PersonalAsset[] }>(
    scoped("/personal-assets"),
    "資産の取得に失敗しました",
  );
  return json.data ?? [];
}

export type PersonalAssetInput = {
  name: string;
  category: PersonalAssetCategory;
  acquiredOn: string | null;
  acquisitionCost: number | null;
  /** 内訳（parts）を送るときは省略できる（内訳の合計になる） */
  currentValue?: number;
  countAsAsset: boolean;
  note: string | null;
  /** 事業利用（個人事業主モードで表示・集計する） */
  businessUse?: boolean;
  // 借入の項目（以前の資産の画面から送っていたもの。今の画面は借入金の画面で入力するので送らない）
  linkedAccountId?: number | null;
  debtStartOn?: string | null;
  debtPayoffDue?: string | null;
  debtInitialAmount?: number | null;
  debtInterestRate?: number | null;
  debtResidualValue?: number | null;
  valuationMethod?: ValuationMethod;
  valuationRate?: number | null;
  usefulLifeYears?: number | null;
  buildingStructure?: BuildingStructure | null;
  /** 内訳。空の配列で内訳をやめる */
  parts?: PersonalAssetPartInput[];
};

// 新規登録は未入力の項目を送らない（サーバー側の既定値に任せる）
export async function postPersonalAsset(data: PersonalAssetInput): Promise<void> {
  const body = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== null && v !== ""));
  await request("/personal-assets", "保存に失敗しました", jsonInit("POST", body));
}

export async function patchPersonalAsset(
  id: number,
  data: Partial<PersonalAssetInput>,
): Promise<void> {
  await request(`/personal-assets/${id}`, "更新に失敗しました", jsonInit("PATCH", data));
}

export async function deletePersonalAsset(id: number): Promise<void> {
  await request(`/personal-assets/${id}`, "資産の削除に失敗しました", { method: "DELETE" });
}

// ── 仕訳帳（閲覧のみ。入力・承認・証憑の添付は web 版）──────────────────────────
export type JournalEntry = {
  id: number;
  transactionDate: string;
  description: string;
  paymentMethod: string;
  taxCategory: string;
  approvalStatus: string;
  details: { id: number; side: string; amount: number; note: string | null; account: Account }[];
  receipts: { id: number; fileName: string; fileType: string }[];
};

// web 版 仕訳帳と同じく年月で絞り込む（最大 100 件）
export async function fetchJournals(
  year: number,
  month: number,
): Promise<{ data: JournalEntry[]; total: number }> {
  const json = await request<{ data?: JournalEntry[]; total?: number }>(
    `/journals?year=${year}&month=${month}&limit=100`,
    "仕訳帳の取得に失敗しました",
  );
  return { data: json.data ?? [], total: json.total ?? 0 };
}

// 個人事業主モードの仕訳帳: 実績から作った仕訳（web の lib/accounting/auto-journal.ts。閲覧のみ）
export type AutoJournal = {
  no: number;
  date: string;
  description: string;
  lines: {
    key: string;
    side: "debit" | "credit";
    amount: number;
    account: { key: string; code: string; name: string; sub: string | null };
  }[];
};

export async function fetchAutoJournals(
  year: number,
  month: number,
): Promise<{
  data: AutoJournal[];
  total: number;
  skippedJournals: { id: number; date: string; description: string }[];
}> {
  const json = await request<{
    data?: AutoJournal[];
    total?: number;
    skippedJournals?: { id: number; date: string; description: string }[];
  }>(`/journals/auto?year=${year}&month=${month}`, "仕訳帳の取得に失敗しました");
  return {
    data: json.data ?? [],
    total: json.total ?? 0,
    skippedJournals: json.skippedJournals ?? [],
  };
}

// ── インボイス（閲覧のみ。作成・発行・入金・削除は web 版）──────────────────────────
export type Invoice = {
  id: number;
  invoiceNumber: string;
  customerName: string;
  customerAddress: string | null;
  issueDate: string;
  dueDate: string;
  status: string;
  subtotal: string;
  taxAmount: string;
  total: string;
  note: string | null;
  lines: {
    description: string;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    amount: string;
  }[];
};

export async function fetchInvoices(): Promise<Invoice[]> {
  const json = await request<{ data?: Invoice[] }>("/invoices", "インボイスの取得に失敗しました");
  return json.data ?? [];
}

// ── 決算（閲覧のみ。決算確定・申告書類・e-Tax XML は web 版）──────────────────────
export type ClosingAccountRow = {
  accountId: number;
  code: string;
  name: string;
  soleName?: string | null;
  corporateName?: string | null;
  category: string;
  total: number;
  businessRate?: number;
  deductible?: number;
};

// web 版 /closing と同じ GET /closing/statements の内容
export type ClosingStatements = {
  fiscalYear: number;
  pnl: {
    revenue: ClosingAccountRow[];
    revenueTotal: number;
    cogs: ClosingAccountRow[];
    cogsTotal: number;
    grossProfit: number;
    expenses: ClosingAccountRow[];
    expenseTotal: number;
    expenseDeductible: number;
    netIncome: number;
  };
  bs: {
    assets: ClosingAccountRow[];
    assetTotal: number;
    liabilities: ClosingAccountRow[];
    liabilityTotal: number;
    equity: number;
  };
  ratios: {
    currentRatio: number | null;
    equityRatio: number | null;
    roa: number | null;
    roe: number | null;
    grossProfitRate: number | null;
    operatingMargin: number | null;
  };
  trialBalance: ClosingAccountRow[];
  monthly: Record<string, { revenue: number; cogs: number; expense: number }>;
  closeStatus: { status: string; closedAt: string | null } | null;
};

export async function fetchClosing(year: number): Promise<ClosingStatements> {
  return request<ClosingStatements>(
    scoped(`/closing/statements?year=${year}`),
    "決算データの取得に失敗しました",
  );
}

// ── 控除・確定申告（閲覧のみ。入力は web 版）─────────────────────────────────
export type TaxReturn = {
  year: number;
  ledger: TaxLedger;
  inputs: TaxInputs;
  rulesInfo: { baseYear: number; fallback: boolean; changed: string[] };
  estimate: TaxEstimate;
};

/** 個人事業主モードでは事業所得を決算の数字から下書きする（scope=business） */
export async function fetchTaxReturn(year: number): Promise<TaxReturn> {
  const json = await request<{ data: TaxReturn }>(
    scoped(`/tax-return?year=${year}`),
    "控除・確定申告のデータの取得に失敗しました",
  );
  return json.data;
}

// ── 申告書の転記用 PDF（GET /tax-return/forms・/tax-return/forms/[form]）──
export type TaxFormItem = {
  key: string;
  title: string;
  group: string;
  needed: boolean;
  why: string;
  pageCount: number;
};

export async function fetchTaxForms(year: number): Promise<TaxFormItem[]> {
  const json = await request<{ data: TaxFormItem[] }>(
    scoped(`/tax-return/forms?year=${year}`),
    "申告書の一覧を取得できませんでした",
  );
  return json.data;
}

/** 申告書の PDF を端末のキャッシュに保存し、そのファイルの URI を返す（共有シートで開く） */
export async function downloadTaxFormPdf(year: number, key: string): Promise<string> {
  const dest = new FsFile(Paths.cache, `tax-form-${year}-${key}.pdf`);
  const file = await FsFile.downloadFileAsync(
    `${API_BASE_URL}${scoped(`/tax-return/forms/${key}?year=${year}&download=1`)}`,
    dest,
    { headers: _session ? { Authorization: `Bearer ${_session}` } : {}, idempotent: true },
  );
  return file.uri;
}

// ── 法人ガバナンス（閲覧のみ。追加・削除は web 版）───────────────────────────────
export type Officer = {
  id: number;
  name: string;
  title: string;
  termStart: string;
  termEnd: string;
  salary: string | null;
};
export type ShareholderMeeting = {
  id: number;
  meetingDate: string;
  meetingType: string;
  agenda: string;
  resolution: string | null;
};
export type Dividend = {
  id: number;
  resolutionDate: string;
  paymentDate: string;
  perShareAmount: string;
  totalAmount: string;
};
export type Announcement = {
  id: number;
  announcementDate: string;
  method: string;
  content: string | null;
  fiscalYear: number;
};
export type Governance = {
  tenants: { id: number; name: string; type: string }[];
  officers: Officer[];
  meetings: ShareholderMeeting[];
  dividends: Dividend[];
  announcements: Announcement[];
};

// web 版 /governance と同じ 5 本の一覧（tenantId 省略で全テナント）
export async function fetchGovernance(tenantId: number | null): Promise<Governance> {
  const qs = tenantId ? `?tenantId=${tenantId}` : "";
  const list = <T>(path: string, label: string) =>
    request<{ data?: T[] }>(path, `${label}の取得に失敗しました`).then((j) => j.data ?? []);
  const [tenants, officers, meetings, dividends, announcements] = await Promise.all([
    list<Governance["tenants"][number]>("/tenants", "テナント"),
    list<Officer>(`/officers${qs}`, "役員情報"),
    list<ShareholderMeeting>(`/shareholder-meetings${qs}`, "株主総会"),
    list<Dividend>(`/dividends${qs}`, "配当"),
    list<Announcement>(`/announcements${qs}`, "決算公告"),
  ]);
  return { tenants, officers, meetings, dividends, announcements };
}

// ── 設定（閲覧のみ。変更は web 版で行う）──────────────────────────────────
export type BusinessProfile = {
  tradeName: string | null;
  ownerName: string | null;
  openedOn: string | null;
  blueReturn: boolean;
  invoiceNumber: string | null;
  taxationType: string | null;
};
export type TaxSetting = { taxYear: number; taxationType: string; simplifiedRate: string | null };
export type SettingsSnapshot = {
  profile: BusinessProfile | null;
  taxSettings: TaxSetting[];
  mfaEnabled: boolean;
  /** 自分の表示名とログインのメールアドレス */
  userName: string;
  email: string;
};

export async function fetchSettingsSnapshot(): Promise<SettingsSnapshot> {
  const [profile, tax, me] = await Promise.all([
    request<{ data?: BusinessProfile | null }>(
      "/business-profile",
      "事業者情報の取得に失敗しました",
    ),
    request<{ data?: TaxSetting[] }>("/tax-settings", "消費税設定の取得に失敗しました"),
    request<{ user?: { mfaEnabled?: boolean; name?: string; email?: string } }>(
      "/auth/me",
      "ユーザー情報の取得に失敗しました",
    ),
  ]);
  return {
    profile: profile.data ?? null,
    taxSettings: tax.data ?? [],
    mfaEnabled: me.user?.mfaEnabled ?? false,
    userName: me.user?.name ?? "",
    email: me.user?.email ?? "",
  };
}

// 自分の表示名を変える（web 版 PATCH /api/auth/me）
export async function patchMe(name: string): Promise<void> {
  await request("/auth/me", "表示名の変更に失敗しました", jsonInit("PATCH", { name }));
}

// ── SSO（共通の認証サーバー。仕様は認証サーバーのリポジトリの docs/runbooks/app-integration.md）──────
export type SsoIdentities = {
  sso_enabled: boolean;
  sso_name: string | null;
  can_link: boolean;
  identities: { provider: string; email: string | null }[];
  sso_only: boolean;
  login_method: "pwd" | "sso";
};

export const ssoStartUrl = (params: URLSearchParams) => `${API_BASE_URL}/auth/sso/start?${params}`;

/** SSO が使えるか。使えないとき・取れないときは null（ボタンを出さない） */
export async function fetchSsoName(): Promise<string | null> {
  try {
    const res = await fetchWithTimeout(`${API_BASE_URL}/auth/providers`);
    if (!res.ok) return null;
    const j = (await res.json()) as { sso?: boolean; sso_name?: string | null };
    return j.sso ? j.sso_name || "SSO" : null;
  } catch {
    return null;
  }
}

export const fetchSsoIdentities = () =>
  request<SsoIdentities>("/me/identities", "SSO の状態を取得できませんでした");
export const createSsoIntent = () =>
  request<{ intent: string }>("/me/identities/sso/intent", "連携を始められませんでした", {
    method: "POST",
  });
export const unlinkSso = () =>
  request<{ unlinked: boolean }>("/me/identities/sso", "連携を解除できませんでした", {
    method: "DELETE",
  });
export const setSsoOnly = (enabled: boolean) =>
  request<{ sso_only: boolean }>("/me/sso-only", "切り替えられませんでした", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });

/** 結果コードと code_verifier の交換。ログインならセッションを保存してユーザーを返す。失敗は status を返す */
export async function exchangeSso(
  code: string,
  verifier: string,
): Promise<{ ok: true; user: UserInfo | null } | { ok: false; status: number }> {
  const res = await apiFetch("/auth/sso/exchange", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier }),
  });
  if (!res.ok) return { ok: false, status: res.status };
  const json = await res.json().catch(() => ({}));
  if (json.mode !== "login") return { ok: true, user: null };
  if (!json.data?.sessionId) return { ok: false, status: 500 };
  await setSession(json.data.sessionId as string);
  return { ok: true, user: { id: json.data.id, name: json.data.name, role: json.data.role } };
}
