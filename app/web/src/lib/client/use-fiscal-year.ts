"use client";

import { useSyncExternalStore } from "react";
import { createStoredValue } from "@/lib/client/stored-value";

// 対象年度（暦年。1〜12 月）。左のメニュー（AppShell）で選び、どの画面も同じ年度を表示する。
// 表示モード（use-view-mode.ts）と同じく localStorage に保存し、各画面はこのフックで読むだけでよい。
// 期の集計（KPI の当期累計など）は tenants.closingMonth で別に扱う。

const STORAGE_KEY = "fiscalYear";

export const currentCalendarYear = () => new Date().getFullYear();

const store = createStoredValue<number>(
  () => {
    const v = Number(localStorage.getItem(STORAGE_KEY));
    return Number.isInteger(v) && v >= 2000 && v <= 2100 ? v : null;
  },
  (year) => localStorage.setItem(STORAGE_KEY, String(year)),
);

/** 対象年度を変える（AppShell の年度切替から呼ぶ） */
export const setFiscalYear = store.set;

/** 対象年度。既定は今年。左のメニューで変えると、開いているどの画面にも反映される */
export function useFiscalYear(): number {
  return useSyncExternalStore(store.subscribe, store.get, () => null) ?? currentCalendarYear();
}
