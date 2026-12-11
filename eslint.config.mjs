import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  ...compat.extends("next/core-web-vitals", "next/typescript"),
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
              group: ["@/lib/auth/*", "@azure/msal-*"],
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
      ],
    },
  },
];

export default eslintConfig;
