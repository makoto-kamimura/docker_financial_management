import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettierConfig from "eslint-config-prettier";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  prettierConfig,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "warn",
      // eslint-config-next 16 で入った React Compiler 向けの規則。今のコードに当てはまる箇所があるので、
      // 書き直すまでは警告にとどめる（エラーにすると Next.js 16 への更新と画面の書き直しが 1 つの変更になるため）
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/use-memo": "warn",
    },
  },
  // next lint は .next などを自動で外していたが、eslint を直接動かすので明示する
  globalIgnores([
    ".next/**",
    "node_modules/**",
    "out/**",
    "next-env.d.ts",
    "test-results/**",
    "playwright-report/**",
  ]),
]);

export default eslintConfig;
