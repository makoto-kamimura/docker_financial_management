/** 印刷の画面の右上に出すボタン（印刷には出ない） */
export function PrintButtons() {
  return (
    <div className="no-print fixed top-4 right-4 flex gap-2 z-50">
      <button
        onClick={() => window.print()}
        className="px-4 py-2 bg-indigo-600 text-white text-sm rounded-lg shadow hover:bg-indigo-700"
      >
        🖨 印刷 / PDF保存
      </button>
      <button
        onClick={() => window.close()}
        className="px-4 py-2 border border-gray-300 text-sm rounded-lg shadow hover:bg-gray-50"
      >
        閉じる
      </button>
    </div>
  );
}
