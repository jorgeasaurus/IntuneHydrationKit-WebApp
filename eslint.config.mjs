import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";
import { aiLintPlugin } from "./scripts/eslint/ai-lint-plugin.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    files: [
      "app/**/*.{ts,tsx}",
      "components/**/*.{ts,tsx}",
      "hooks/**/*.{ts,tsx}",
      "lib/**/*.{ts,tsx}",
      "types/**/*.{ts,tsx}",
    ],
    plugins: {
      "ai-lint": aiLintPlugin,
    },
    rules: {
      "ai-lint/no-empty-catch": "error",
      "ai-lint/layer-boundaries": "error",
      "ai-lint/no-magic-timeout": "error",
      "ai-lint/no-trivial-passthrough-wrapper": "error",
      "ai-lint/no-boolean-flag-soup": "error",
    },
  },
  {
    files: ["scripts/**/*.js"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    files: ["app/api/**/*.{ts,tsx}", "lib/graph/endpoints.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/lib/auth",
                "@/lib/auth/**",
                "**/lib/auth/**",
                "@azure/msal-*",
              ],
              message:
                "Server-safe modules must not import browser-only authentication code.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}"],
    rules: {
      "react/jsx-no-target-blank": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/(?:^|\\s)dark:/]",
          message:
            "Fixed dark theme UI must use explicit dark-surface colors instead of dark: Tailwind variants.",
        },
        {
          selector: "TemplateElement[value.raw=/(?:^|\\s)dark:/]",
          message:
            "Fixed dark theme UI must use explicit dark-surface colors instead of dark: Tailwind variants.",
        },
        {
          selector: "Literal[value=/(?:^|\\s)bg-white(?:$|\\s)/]",
          message:
            "Fixed dark theme UI must not use opaque bg-white backgrounds; use dark glass surfaces or translucent white tints (bg-white/...).",
        },
        {
          selector: "TemplateElement[value.raw=/(?:^|\\s)bg-white(?:$|\\s)/]",
          message:
            "Fixed dark theme UI must not use opaque bg-white backgrounds; use dark glass surfaces or translucent white tints (bg-white/...).",
        },
        {
          selector:
            "JSXOpeningElement[name.name='button']:not(:has(JSXAttribute[name.name='type']))",
          message:
            "Raw <button> elements must declare an explicit type attribute (or reuse @/components/ui/button).",
        },
        {
          selector:
            "JSXAttribute[name.name=/^aria-(?:expanded|selected|checked|disabled|hidden|pressed|required|busy)$/] Identifier[name='undefined']",
          message:
            "Boolean ARIA attributes must resolve to explicit booleans, not undefined.",
        },
      ],
    },
  },
];

export default eslintConfig;
