import type { ConfigContext, ExpoConfig } from "expo/config";

// app.json をもとにして、公開リポジトリに書かない値だけを環境変数で上書きする。
// APP_BUNDLE_ID は iOS の bundleIdentifier と Android の package に使う。
// アプリの中の JS からは読まないので、名前に EXPO_PUBLIC_ を付けない (付けるとバンドルに埋め込まれる)。
// 未設定なら app.json のまま (ID なし)。Expo Go で動かすだけなら要らない。
export default ({ config }: ConfigContext): ExpoConfig => {
  const appId = process.env.APP_BUNDLE_ID;
  if (!appId) return config as ExpoConfig;
  return {
    ...config,
    ios: { ...config.ios, bundleIdentifier: appId },
    android: { ...config.android, package: appId },
  } as ExpoConfig;
};
