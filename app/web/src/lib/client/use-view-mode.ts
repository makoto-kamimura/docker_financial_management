"use client";

import { useSyncExternalStore } from "react";
import type { ViewMode } from "@/lib/shared/display-name";
import { scopeOfMode, type ActualsScope } from "@/lib/shared/business-use";
import { createStoredValue } from "@/lib/client/stored-value";

const STORAGE_KEY = "viewMode";
const VALID_MODES: readonly ViewMode[] = ["household", "sole", "corporate"];

const store = createStoredValue<ViewMode>(
  () => {
    const v = localStorage.getItem(STORAGE_KEY);
    return v && (VALID_MODES as readonly string[]).includes(v) ? (v as ViewMode) : null;
  },
  (mode) => localStorage.setItem(STORAGE_KEY, mode),
);

/** 表示モードを変えて保存する（AppShell のモード切替から呼ぶ） */
export const setStoredViewMode = store.set;

// F-10: ダッシュボードのステップ進捗チェックリスト「モード切替経験」判定用。
// AppShell の changeViewMode() がモード実切替のたびに "true" をセットする。
export function hasSwitchedViewMode(): boolean {
  return localStorage.getItem("viewmode-switched") === "true";
}

// AppShell のモード切替ピル（家計/個人/法人）と同期する現在の観点モード。
// AppShell が setStoredViewMode で変えると、このフックを使う画面にも反映される。
export function useViewMode(initial: ViewMode = "household"): ViewMode {
  return useSyncExternalStore(store.subscribe, store.get, () => null) ?? initial;
}

/** 保存済みの表示モードを読めたか（サーバーの描画と、ブラウザでの最初の描画では false） */
export function useViewModeLoaded(): boolean {
  return useSyncExternalStore(
    store.subscribe,
    () => true,
    () => false,
  );
}

/**
 * 表示モードから決めた実績の範囲（個人事業主モードは business）。モードを読むまでは null。
 * 画面は null の間は取得しない（useQuery の enabled）。家庭の数字が一瞬見えてから事業の数字に
 * 切り替わるのを防ぐため。取得のキーには範囲を入れる。
 */
export function useActualsScope(): ActualsScope | null {
  return useSyncExternalStore(
    store.subscribe,
    () => scopeOfMode(store.get() ?? "household"),
    () => null,
  );
}
