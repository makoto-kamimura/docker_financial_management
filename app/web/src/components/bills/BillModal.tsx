"use client";

// 買掛金・売掛金のダイアログの外枠と入力欄。

import { useState, type ReactNode } from "react";

/** 送信の処理（送信中の印と、サーバーが返したエラーを持つ） */
export function useBillSubmit(url: string, failedMessage: string, onDone: () => void) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(body: unknown) {
    setSaving(true);
    setError(null);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      onDone();
    } else {
      const j = await res.json().catch(() => ({}));
      setError((j as { error?: string }).error ?? failedMessage);
    }
    setSaving(false);
  }
  return { saving, error, submit };
}

export function BillModal({
  width,
  children,
  error,
  submitLabel,
  saving,
  onSubmit,
  onClose,
}: {
  width: string;
  children: ReactNode;
  error: string | null;
  submitLabel: string;
  saving: boolean;
  onSubmit: () => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
      <div className={`bg-white rounded-xl shadow-xl p-6 ${width}`}>
        {children}
        {error && <p className="text-red-600 text-sm mt-2">{error}</p>}
        <div className="mt-4 flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg border border-slate-200 text-sm text-slate-600 hover:bg-slate-50"
          >
            キャンセル
          </button>
          <button type="button" onClick={onSubmit} disabled={saving} className="btn-primary">
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function BillField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-slate-600">{label}</span>
      {children}
    </label>
  );
}

export function BillInput<T extends string | number>({
  label,
  type = "text",
  value,
  onChange,
  placeholder,
}: {
  label: string;
  type?: "text" | "number" | "date";
  value: T;
  onChange: (value: T) => void;
  placeholder?: string;
}) {
  return (
    <BillField label={label}>
      <input
        type={type}
        className="input-field mt-1 w-full"
        value={value}
        onChange={(e) =>
          onChange((type === "number" ? Number(e.target.value) : e.target.value) as T)
        }
        placeholder={placeholder}
        min={type === "number" ? 0 : undefined}
      />
    </BillField>
  );
}
