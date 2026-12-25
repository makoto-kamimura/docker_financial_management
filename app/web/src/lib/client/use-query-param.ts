"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** 開いたときの URL のパラメーター。サーバーの描画では読めないので null（Suspense は要らない） */
export function useQueryParam(name: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => new URLSearchParams(window.location.search).get(name),
    () => null,
  );
}
