// 確かめてから削除する。失敗したら理由を知らせる
import { Alert } from "react-native";

export function confirmDelete(title: string, message: string, action: () => Promise<void>) {
  Alert.alert(title, message, [
    { text: "キャンセル", style: "cancel" },
    {
      text: "削除",
      style: "destructive",
      onPress: async () => {
        try {
          await action();
        } catch (e) {
          Alert.alert("削除エラー", e instanceof Error ? e.message : "削除に失敗しました");
        }
      },
    },
  ]);
}
