"use client";

import { useState } from "react";

const UNSET = Symbol("unset");

/**
 * 値が前の描画から変わったか（最初の描画も true）。変わった値に合わせて、描画の中で state をそろえるのに使う。
 *
 *   if (useChanged(year)) setOffset(0);
 *
 * useEffect で setState すると、古い state のままの画面を一度出してから描き直すことになる。
 * 描画の中でなら、React がその描画を捨てて、そろえた state で描き直す（画面には出ない）。
 */
export function useChanged(value: unknown): boolean {
  const [previous, setPrevious] = useState<unknown>(UNSET);
  if (Object.is(previous, value)) return false;
  setPrevious(value);
  return true;
}
