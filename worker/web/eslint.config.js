import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const nodeGlobals = { AbortSignal: "readonly", process: "readonly", Buffer: "readonly", console: "readonly", fetch: "readonly", URL: "readonly", setTimeout: "readonly" };
const browserGlobals = { setTimeout: "readonly", window: "readonly", document: "readonly", localStorage: "readonly", self: "readonly", caches: "readonly", fetch: "readonly", Response: "readonly", URL: "readonly" };

export default tseslint.config(
  { ignores: ["node_modules", "dist", "dist-preview", "test-results", "playwright-report", ".e2e"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: { attributes: false } }],
    },
  },
  {
    files: ["*.js", "scripts/**/*.mjs", "e2e/**/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: nodeGlobals },
  },
  {
    files: ["public/**/*.js"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: { ...tseslint.configs.disableTypeChecked.languageOptions, globals: browserGlobals, sourceType: "script" },
  },
);
