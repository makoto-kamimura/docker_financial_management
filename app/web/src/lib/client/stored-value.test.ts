import { describe, expect, it, vi } from "vitest";
import { createStoredValue } from "./stored-value";

/** localStorage の代わり */
function setup(initial: string | null) {
  const storage = { value: initial };
  const store = createStoredValue<string>(
    () => storage.value,
    (v) => {
      storage.value = v;
    },
  );
  return { storage, store };
}

describe("createStoredValue", () => {
  it("保存済みの値を読む。無ければ null", () => {
    expect(setup("a").store.get()).toBe("a");
    expect(setup(null).store.get()).toBeNull();
  });

  it("set すると保存して、購読している画面に知らせる", () => {
    const { storage, store } = setup("a");
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.set("b");
    expect(storage.value).toBe("b");
    expect(store.get()).toBe("b");
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.set("c");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("開いている間は、ほかのタブの変更で値を変えない。開き直したら取り込む", () => {
    const { storage, store } = setup("a");
    const unsubscribe = store.subscribe(() => {});
    storage.value = "other-tab";
    expect(store.get()).toBe("a");

    unsubscribe();
    store.subscribe(() => {});
    expect(store.get()).toBe("other-tab");
  });

  it("読み書きに失敗しても、開いている画面の値は変わる", () => {
    const fail = () => {
      throw new Error("denied");
    };
    const store = createStoredValue<string>(fail, fail);
    expect(store.get()).toBeNull();
    store.set("b");
    expect(store.get()).toBe("b");
  });
});
