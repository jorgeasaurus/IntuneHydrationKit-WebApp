import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "@/next.config";
import { msalConfig } from "@/lib/auth/msalConfig";
import { createSummary, generateMarkdownReport } from "@/lib/hydration/reporter";
import type { HydrationTask } from "@/types/hydration";
import { getWin32AppTemplates } from "@/templates";

const REPO_ROOT = process.cwd();

function readJson<T>(relativePath: string): T {
  const fullPath = path.join(REPO_ROOT, relativePath);
  return JSON.parse(fs.readFileSync(fullPath, "utf8")) as T;
}

function listFilesRecursive(dir: string, extensions: Set<string>): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(fullPath, extensions));
    } else if (extensions.has(path.extname(entry.name))) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("repository architecture and safety contracts", () => {
  it("keeps package.json and package-lock.json versions synchronized", () => {
    const pkg = readJson<{ version: string }>("package.json");
    const lock = readJson<{
      version: string;
      packages?: Record<string, { version?: string }>;
    }>("package-lock.json");

    expect(lock.version).toBe(pkg.version);
    expect(lock.packages?.[""]?.version).toBe(pkg.version);
  });

  it("keeps Win32 detection scripts read-only without mutating install commands", () => {
    const forbiddenMutatingPatterns = [
      /\bInstall-Package\b/i,
      /\bwinget(?:\.exe)?\s+install\b/i,
      /\bAdd-AppxPackage\b/i,
      /\bmsiexec(?:\.exe)?\b/i,
      /\bInvoke-WebRequest\b/i,
      /\bStart-Process\b/i,
    ];

    const templatesWithCommittedScripts = getWin32AppTemplates().filter(
      (template): template is typeof template & { detectionScriptUrl: string } =>
        Boolean(template.detectionScriptUrl),
    );
    expect(templatesWithCommittedScripts.length).toBeGreaterThan(0);

    for (const template of templatesWithCommittedScripts) {
      const scriptPath = path.join(
        REPO_ROOT,
        "public",
        template.detectionScriptUrl,
      );
      const content = fs.readFileSync(scriptPath, "utf8");
      for (const pattern of forbiddenMutatingPatterns) {
        expect(
          content,
          `Mutating command ${pattern} found in ${template.detectionScriptUrl}`,
        ).not.toMatch(pattern);
      }
    }
  });

  it("stores MSAL tokens in sessionStorage and configures security headers", async () => {
    expect(msalConfig.cache?.cacheLocation).toBe("sessionStorage");

    const headerGroups = await nextConfig.headers?.();
    const siteGroup = headerGroups?.find((group) => group.source === "/:path*");
    const headerMap = new Map(
      (siteGroup?.headers ?? []).map((h) => [h.key, h.value]),
    );

    expect(headerMap.get("Content-Security-Policy")).toContain(
      "https://graph.microsoft.com",
    );
    expect(headerMap.get("X-Frame-Options")).toBe("DENY");
    expect(headerMap.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headerMap.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );

    const redirectGroup = headerGroups?.find(
      (group) => group.source === "/auth/redirect",
    );
    const redirectMap = new Map(
      (redirectGroup?.headers ?? []).map((h) => [h.key, h.value]),
    );
    expect(redirectMap.get("X-Frame-Options")).toBe("SAMEORIGIN");
  });

  it("keeps server-safe endpoint constants decoupled from browser auth code", () => {
    const endpointsSource = fs.readFileSync(
      path.join(REPO_ROOT, "lib/graph/endpoints.ts"),
      "utf8",
    );
    expect(endpointsSource).not.toMatch(/@\/lib\/auth|@azure\/msal|\bwindow\b/);
  });

  it("pins Playwright to a dedicated local server port without reusing unknown servers", () => {
    const playwrightSource = fs.readFileSync(
      path.join(REPO_ROOT, "playwright.config.ts"),
      "utf8",
    );
    expect(playwrightSource).toContain("reuseExistingServer: false");
    expect(playwrightSource).toContain("--port 3100");
  });

  it("forbids dark: Tailwind utility classes, opaque bg-white, unsafe links, raw untyped buttons, and undefined boolean ARIA expressions in app/ and components/", () => {
    const sourceFiles = [
      ...listFilesRecursive(path.join(REPO_ROOT, "app"), new Set([".ts", ".tsx"])),
      ...listFilesRecursive(
        path.join(REPO_ROOT, "components"),
        new Set([".ts", ".tsx"]),
      ),
    ];

    const booleanAriaPattern =
      /\baria-(?:expanded|selected|checked|disabled|hidden|pressed|required|busy)=\{[^}]*\bundefined\b[^}]*\}/;

    for (const filePath of sourceFiles) {
      const content = fs.readFileSync(filePath, "utf8");
      const rel = path.relative(REPO_ROOT, filePath);
      expect(content, `Unexpected dark: variant in ${rel}`).not.toMatch(
        /["'`\s]dark:/,
      );
      expect(
        content,
        `Boolean ARIA attribute with undefined fallback in ${rel}`,
      ).not.toMatch(booleanAriaPattern);
      expect(
        content,
        `Opaque bg-white light-mode background in ${rel}`,
      ).not.toMatch(/(?:^|[\s"'`])bg-white(?=$|[\s"'`])/);

      const blankAnchors = content.match(/<a\b[\s\S]*?>/g) ?? [];
      for (const anchorTag of blankAnchors) {
        if (/target=["']_blank["']/.test(anchorTag)) {
          expect(
            anchorTag,
            `External target="_blank" link missing rel="noopener" or "noreferrer" in ${rel}`,
          ).toMatch(/rel=["'][^"']*(?:noopener|noreferrer)/);
        }
      }

      const rawButtons = content.match(/<button\b[\s\S]*?>/g) ?? [];
      for (const buttonTag of rawButtons) {
        expect(
          buttonTag,
          `Raw <button> missing explicit type attribute in ${rel}`,
        ).toMatch(/\btype=/);
      }
    }
  });

  it("distinguishes live vs preview delete wording in Markdown reports and preserves Conditional Access delete safeguards", () => {
    const start = new Date("2026-01-15T10:00:00Z");
    const end = new Date("2026-01-15T10:01:00Z");
    const tasks: HydrationTask[] = [
      {
        id: "del-1",
        category: "groups",
        operation: "delete",
        itemName: "[IHD] Sample Group",
        status: "success",
      },
    ];
    const summary = createSummary("tenant-1", "delete", start, end, tasks);
    const liveMd = generateMarkdownReport(summary, tasks, "succeeded", false);
    const previewMd = generateMarkdownReport(summary, tasks, "succeeded", true);

    expect(liveMd).toContain("**Deleted**: 1");
    expect(previewMd).toContain("**Would Delete**: 1");
    expect(previewMd).toContain("**Deleted**: 0");

    const caGraphSource = fs.readFileSync(
      path.join(REPO_ROOT, "lib/graph/conditionalAccess.ts"),
      "utf8",
    );
    expect(caGraphSource).toContain("hasConditionalAccessHydrationMarker");
    expect(caGraphSource).toContain('policy.state !== "disabled"');
  });
});
