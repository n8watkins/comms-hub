import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // The Hub web app (web/) has its own lint setup: `npm --prefix web run lint`.
  { ignores: ["node_modules", "worker-configuration.d.ts", ".wrangler", "scripts", "web/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  { files: ["*.js", "*.ts"], ignores: ["src/**", "test/**"], ...tseslint.configs.disableTypeChecked },
);
