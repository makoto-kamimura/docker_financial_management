// localStorage に保存する表示の設定（表示モード・対象年度）を、どの画面からも同じ値で読むための入れ物。
// useSyncExternalStore に get・subscribe を渡して使う。サーバーの描画では保存済みの値を読めないので、
// 使う側が getServerSnapshot で既定の値を返す。

export function createStoredValue<T>(read: () => T | null, write: (value: T) => void) {
  let loaded = false;
  let current: T | null = null;
  const listeners = new Set<() => void>();

  const reload = () => {
    try {
      current = read();
    } catch {
      current = null; // localStorage を使えないブラウザの設定
    }
    loaded = true;
  };

  return {
    /** 保存済みの値。まだ無ければ null */
    get(): T | null {
      if (!loaded) reload();
      return current;
    },
    set(value: T) {
      current = value;
      loaded = true;
      try {
        write(value);
      } catch {
        // 保存できなくても、開いている画面の表示には反映する
      }
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      // 画面を開き直したとき（購読が 1 つも無いとき）は読み直して、ほかのタブで変えた値を取り込む。
      // 開いている間は、ほかのタブで変えても切り替えない（入力の途中で範囲や年度が変わらないように）
      if (listeners.size === 0) reload();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
