import { execFileSync, spawnSync } from "node:child_process";
import { createDecipheriv } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { INTUNEWIN_CONTENT_ENTRY, INTUNEWIN_DETECTION_ENTRY } from "@/lib/win32/intuneWinWriter";
import { readStoredZipEntries } from "@/lib/win32/storedZip";
import {
  getWinGetDetectionScript,
  getWinGetInstallCommand,
  getWinGetScripts,
  getWinGetUninstallCommand,
} from "@/lib/win32/wingetScripts";
import { getWin32AppTemplates } from "@/templates/win32Apps";

const require = createRequire(import.meta.url);
const { compareWinGetVersions } = require("../../../scripts/winget-catalog.js");

const STARTER_APPS = getWin32AppTemplates().filter((template) => template.packageUrl && template.winget);
const NOTEPAD = { packageIdentifier: "Notepad++.Notepad++", displayName: "Notepad++", publisher: "Don Ho" };

describe("WinGet wrapper scripts for the latest version", () => {
  it("covers the four starter apps", () => {
    expect(STARTER_APPS.map((template) => template.id).sort()).toEqual([
      "7-zip",
      "google-chrome",
      "mozilla-firefox",
      "visual-studio-code",
    ]);
  });

  it.each(STARTER_APPS.map((template) => [template.id, template] as const))(
    "generates byte-identical scripts for %s",
    (id, template) => {
      const scripts = getWinGetScripts(template.winget!);
      const directory = path.join(process.cwd(), "public/win32-apps", id);
      const read = (name: string) => readFileSync(path.join(directory, name), "utf8");

      expect(scripts.install).toBe(read("Install-WinGetPackage.ps1"));
      expect(scripts.uninstall).toBe(read("Uninstall-WinGetPackage.ps1"));
      expect(scripts.detection).toBe(read("Detect-WinGetPackage.ps1"));
    },
  );
});

describe("prebuilt starter packages", () => {
  it.each(STARTER_APPS.map((template) => [template.id, template] as const))(
    "contain the current scripts for %s",
    async (_id, template) => {
      const bytes = readFileSync(path.join(process.cwd(), `public${template.packageUrl}`));
      const outer = readStoredZipEntries(new Uint8Array(bytes).buffer);
      const xml = Buffer.from(outer.find((entry) => entry.name === INTUNEWIN_DETECTION_ENTRY)!.content).toString("utf8");
      const encrypted = Buffer.from(outer.find((entry) => entry.name === INTUNEWIN_CONTENT_ENTRY)!.content);
      const key = Buffer.from(/<EncryptionKey>([^<]+)</.exec(xml)![1], "base64");
      const decipher = createDecipheriv("aes-256-cbc", key, encrypted.subarray(32, 48));
      const content = Buffer.concat([decipher.update(encrypted.subarray(48)), decipher.final()]);
      const files = Object.fromEntries(
        readStoredZipEntries(new Uint8Array(content).buffer).map((entry) => [entry.name, Buffer.from(entry.content).toString("utf8")]),
      );

      const scripts = getWinGetScripts(template.winget!);
      expect(files).toEqual({
        "Detect-WinGetPackage.ps1": scripts.detection,
        "Install-WinGetPackage.ps1": scripts.install,
        "Uninstall-WinGetPackage.ps1": scripts.uninstall,
      });
    },
  );
});

describe("WinGet wrapper scripts for a pinned version", () => {
  const pinned = getWinGetScripts(NOTEPAD, "8.9.9");
  const latest = getWinGetScripts(NOTEPAD);

  it("pins the install command and leaves the uninstall command as it is", () => {
    expect(getWinGetInstallCommand("Notepad++.Notepad++", "8.9.9")).toBe(
      "winget install --id Notepad++.Notepad++ --exact --version 8.9.9 --silent --scope machine --accept-package-agreements --accept-source-agreements",
    );
    expect(pinned.install).toContain(
      "$wingetCommand = 'winget install --id Notepad++.Notepad++ --exact --version 8.9.9 --silent --scope machine",
    );
    expect(pinned.install.replace(" --version 8.9.9", "")).toBe(latest.install);
    expect(pinned.uninstall).toBe(latest.uninstall);
    expect(getWinGetUninstallCommand("Notepad++.Notepad++")).toBe(
      "winget uninstall --id Notepad++.Notepad++ --exact --scope machine --silent",
    );
  });

  it("detects this version or newer from winget list and the uninstall registry", () => {
    expect(pinned.detection).toContain("$MinimumVersion = '8.9.9'");
    expect(pinned.detection).toContain("$PackageIdentifierPattern = 'Notepad\\+\\+\\.Notepad\\+\\+'");
    expect(pinned.detection).toContain("function Compare-WinGetVersion {");
    expect(pinned.detection).toContain("$listedVersion = Get-WinGetListedVersion -Output $installed");
    expect(pinned.detection).toContain("if (Test-WinGetVersionAtLeast -Version $listedVersion) {");
    expect(pinned.detection).toContain(
      "if (Test-WinGetVersionAtLeast -Version ([string]$application.DisplayVersion)) {",
    );
    expect(pinned.detection).not.toContain("if ($installed -match $PackageIdentifierPattern) {");
    expect(latest.detection).not.toContain("MinimumVersion");
  });

  it("refuses a version or an identifier that is not safe for the command line", () => {
    for (const version of ["1.0 --force", "1.0'", "", "1;calc", "-1"]) {
      expect(() => getWinGetScripts(NOTEPAD, version)).toThrow(/cannot be pinned|not a version/);
    }
    expect(() => getWinGetInstallCommand("Bad Id")).toThrow(/not a valid WinGet package identifier/);
  });

  it("quotes values for PowerShell single-quoted strings", () => {
    const script = getWinGetDetectionScript({ packageIdentifier: "Contoso.Tool", displayName: "O'Brien Tool", publisher: "O'Brien" });
    expect(script).toContain("$DisplayName = 'O''Brien Tool'");
    expect(script).toContain("$Publisher = 'O''Brien'");
  });

  it("stages and runs bootstrapped WinGet under Program Files instead of user-writable folders", () => {
    for (const script of [latest.install, latest.uninstall, latest.detection]) {
      const start = script.indexOf("function Get-WinGetExecutablePath {");
      expect(start).toBeGreaterThan(-1);
      const locatorSection = script.slice(start);
      const codeLines = locatorSection
        .split(/\r?\n/)
        .filter((line) => !/^\s*#/.test(line))
        .join("\n");

      expect(codeLines).toContain("$machineWingetRoot = Join-Path -Path $hydrationRoot -ChildPath 'WinGet'");
      expect(codeLines).not.toMatch(/ProgramData|GetTempPath|\$env:TEMP|Windows\\Temp/);
    }

    expect(latest.install).toContain("$stagingRoot = Join-Path -Path $hydrationRoot -ChildPath 'WinGetBootstrap'");
    expect(latest.uninstall).toContain("$stagingRoot = Join-Path -Path $hydrationRoot -ChildPath 'WinGetBootstrap'");
  });

  it("recognizes SYSTEM without its localized account name", () => {
    for (const script of [latest.install, latest.uninstall, latest.detection]) {
      expect(script).toContain("$isSystem = [System.Security.Principal.WindowsIdentity]::GetCurrent().IsSystem");
      expect(script).not.toContain("NT AUTHORITY");
    }
  });

  it("checks the Microsoft signature of each download before it is used, under a lock", () => {
    for (const script of [latest.install, latest.uninstall]) {
      const steps = [
        "Assert-WinGetBootstrapPathSecure -Path $programFilesRoot",
        "Assert-WinGetBootstrapPathSecure -Path $hydrationRoot",
        "Assert-WinGetBootstrapPathSecure -Path $lockPath",
        "$null = New-Item -Path $hydrationRoot -ItemType Directory -Force",
        "$lockStream = Open-WinGetBootstrapLock -Path $lockPath",
        "Protect-WinGetBootstrapPath -Path $lockPath",
        "Assert-WinGetBootstrapPathSecure -Path $lockPath",
        "Assert-WinGetBootstrapPathSecure -Path $programFilesRoot",
        "Assert-WinGetBootstrapPathSecure -Path $hydrationRoot",
        "Assert-WinGetBootstrapPathSecure -Path $machineWingetRoot",
        "Assert-WinGetBootstrapPathSecure -Path $machineWingetExe",
        "if (Test-WinGetExecutable -Path $machineWingetExe) {",
        "$null = Install-VCRedist -Architecture $bootstrapArchitecture",
        "-OutFile $bundlePath",
        "Assert-MicrosoftSignature -Path $bundlePath",
        "::ExtractToDirectory($bundlePath, $bundleExtractPath)",
        "Assert-MicrosoftSignature -Path $msixPath.FullName",
        "::ExtractToDirectory($msixPath.FullName, $msixExtractPath)",
        "} finally {",
        "if ($lockStream) {",
        "Remove-Item -Path $stagingRoot -Recurse -Force",
        "$lockStream.Dispose()",
      ];
      let position = script.indexOf("function Install-WinGetSystemBootstrap {");
      for (const step of steps) {
        const next = script.indexOf(step, position);
        expect(next, step).toBeGreaterThan(position);
        position = next;
      }

      position = script.indexOf("function Install-VCRedist {");
      for (const step of [
        "-OutFile $vcRedistPath",
        "Assert-MicrosoftSignature -Path $vcRedistPath",
        "Start-Process -FilePath $vcRedistPath",
      ]) {
        const next = script.indexOf(step, position);
        expect(next, step).toBeGreaterThan(position);
        position = next;
      }
    }
  });

  it("serializes bootstrap with an exclusive Program Files lock file and omits the old global mutex", () => {
    for (const script of [latest.install, latest.uninstall]) {
      expect(script).not.toContain("Global\\IntuneHydrationKit-WinGetBootstrap");
      expect(script).not.toContain("New-WinGetBootstrapMutex");
      expect(script).not.toContain("System.Threading.Mutex");
      expect(script).not.toContain("MutexSecurity");
      expect(script).not.toContain("MutexAcl");
      expect(script).not.toContain("WaitOne");
      expect(script).toContain("function Test-WinGetBootstrapPrivilegedSid");
      expect(script).toContain("function Assert-WinGetBootstrapPathSecure");
      expect(script).toContain("function Protect-WinGetBootstrapPath");
      expect(script).toContain("function Open-WinGetBootstrapLock");
      expect(script).toContain("$lockStream = Open-WinGetBootstrapLock -Path $lockPath");
      expect(script).toContain("System.IO.FileMode]::CreateNew");
      expect(script).toContain("System.IO.FileSystemAclExtensions");
      expect(script).toContain("S-1-5-18");
      expect(script).toContain("S-1-5-32-544");
      expect(script).toContain("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");
      expect(script).toContain("S-1-3-0");
      expect(script).toContain("S-1-3-4");
      expect(script).toContain("can be written by");
      expect(script).toContain("[int64]");
      expect(script).toContain("0x40000000");
      expect(script).toContain("0x10000000");
      expect(script).toContain("D:P(A;;FA;;;SY)(A;;FA;;;BA)");
      expect(script).toContain("Protect-WinGetBootstrapPath -Path $lockPath");
      expect(script).not.toContain("Protect-WinGetBootstrapPath -Path $hydrationRoot");
      expect(script).toContain("$lockPath = Join-Path -Path $hydrationRoot -ChildPath 'WinGetBootstrap.lock'");
      expect(script).toContain("[Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12");
      expect(script).toMatch(/if \(\$lockStream\) \{\r?\n\s+Remove-Item -Path \$stagingRoot/);
      expect(script).toContain("Another WinGet bootstrap did not finish in time");
      expect(script).toContain("Start-Sleep -Seconds 2");
      expect(script).toContain("[System.Security.AccessControl.FileSystemRights](");
      expect(script).toContain("[string]$Path,");
      expect(script).toContain("[System.Security.AccessControl.FileSystemRights]$rights,");
      expect(script).toContain("[int]4096,");
      expect(script).toContain("[System.Security.AccessControl.FileSecurity]$security");
      expect(script.indexOf("function Test-WinGetBootstrapPrivilegedSid {")).toBeLessThan(
        script.indexOf("function Install-WinGetSystemBootstrap {"),
      );
      expect(script.indexOf("function Assert-WinGetBootstrapPathSecure {")).toBeLessThan(
        script.indexOf("function Install-WinGetSystemBootstrap {"),
      );

      const systemStart = script.indexOf(
        "throw 'winget.exe could not be located for this user context.",
      );
      const systemSteps = [
        "Assert-WinGetBootstrapPathSecure -Path $programFilesRoot",
        "Assert-WinGetBootstrapPathSecure -Path $hydrationRoot",
        "Assert-WinGetBootstrapPathSecure -Path $machineWingetRoot",
        "Assert-WinGetBootstrapPathSecure -Path $machineWingetExe",
        "if (Test-WinGetExecutable -Path $machineWingetExe) {",
        "$null = Install-WinGetSystemBootstrap",
        "Assert-WinGetBootstrapPathSecure -Path $programFilesRoot",
        "Assert-WinGetBootstrapPathSecure -Path $hydrationRoot",
        "Assert-WinGetBootstrapPathSecure -Path $machineWingetRoot",
        "Assert-WinGetBootstrapPathSecure -Path $machineWingetExe",
        "if (Test-WinGetExecutable -Path $machineWingetExe) {",
      ];
      let systemPosition = systemStart;
      expect(systemStart).toBeGreaterThan(-1);
      for (const step of systemSteps) {
        const next = script.indexOf(step, systemPosition);
        expect(next, step).toBeGreaterThan(systemPosition);
        systemPosition = next;
      }
    }
  });

  it("matches the PowerShell module bootstrap fragment from module PR 202", () => {
    // Pinned copy of IntuneHydrationKit Reference/Install-WinGetPackage-Sample.ps1 at 02a3b25.
    const sample = readFileSync(
      path.join(__dirname, "fixtures", "module-Install-WinGetPackage-Sample-02a3b25.ps1"),
      "utf8",
    );
    const extract = (script: string) => {
      const start = script.indexOf("function Get-WinGetExecutablePath {");
      const end = script.indexOf("$wingetCommand =", start);
      expect(start).toBeGreaterThan(-1);
      expect(end).toBeGreaterThan(start);
      return script.slice(start, end).replace(/\r\n/g, "\n").trimEnd();
    };
    expect(extract(latest.install)).toBe(extract(sample));
    expect(extract(latest.uninstall)).toBe(extract(sample));
  });

  it("downloads without a progress bar, which slows Windows PowerShell 5.1", () => {
    for (const script of [latest.install, latest.uninstall]) {
      const start = script.indexOf("function Invoke-WinGetBootstrapDownload {");
      const body = script.slice(start, script.indexOf("Invoke-WebRequest @downloadParams", start));
      expect(start).toBeGreaterThan(-1);
      expect(body).toContain("$ProgressPreference = 'SilentlyContinue'");
    }
  });

  it("silences log calls inside Install-WinGetSystemBootstrap and guards winget list with try/catch and exit code", () => {
    for (const wrapper of [latest.install, latest.uninstall]) {
      const start = wrapper.indexOf("function Install-WinGetSystemBootstrap {");
      const end = wrapper.indexOf("if (-not $isSystem) {", start);
      const bootstrapBody = wrapper.slice(start, end);
      const logLines = bootstrapBody
        .split(/\r?\n/)
        .filter((line) => line.includes("Write-WinGetWrapperLog"));
      expect(logLines.length).toBeGreaterThan(0);
      for (const line of logLines) {
        expect(line.trimStart().startsWith("$null = Write-WinGetWrapperLog")).toBe(true);
      }
      expect(wrapper).toContain("$null = Install-WinGetSystemBootstrap");
    }

    for (const detect of [latest.detection, pinned.detection]) {
      expect(detect).toContain("if ($LASTEXITCODE -eq 0");
      expect(detect).toContain("falling back to uninstall registry.");
    }
    expect(latest.detection).toContain("if ($LASTEXITCODE -eq 0 -and ($installed -match \"(?:^|\\s)$PackageIdentifierPattern(?:\\s|$)\"))");
  });
});

const VERSION_PAIRS: Array<[string, string]> = [
  ["1.10", "1.9"],
  ["2024.10", "2024.1"],
  ["24.09", "24.9"],
  ["1.0", "1"],
  ["1.0.0.0", "1"],
  ["1.2.3.4", "1.2.3"],
  ["10.0", "9.99"],
  ["0.102.3101", "0.101.2362.0"],
  ["26288.2004.5269.3420", "26276.513.5241.9675"],
  ["20240101.1", "2024.1"],
  ["v1.2", "1.2"],
  ["V2.0", "1.9"],
  ["1.1-beta", "1.1"],
  ["1.0-beta", "1.0"],
  ["1.2a", "1.2b"],
  ["1.2A", "1.2a"],
  ["1.0-rc.2", "1.0-rc.10"],
  ["beta.1", "0.1"],
  ["2.0 ", " 2.0"],
  ["1..2", "1.0.2"],
  ["99999999999999999999", "1"],
  ["18446744073709551615", "18446744073709551614"],
  ["1.2_x", "1.2a"],
  ["", "0"],
  ["160.0", "159.0.1"],
  ["2026-11-05", "2026-11-04"],
];

const pwshAvailable = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;

/** The PowerShell functions of the pinned detection script, without the script body. */
function detectionFunctions(minimumVersion: string): string {
  const script = getWinGetDetectionScript(NOTEPAD, minimumVersion);
  const start = script.indexOf("function ConvertTo-WinGetVersionParts {");
  const end = script.indexOf("function Test-InstalledApplicationRegistry {");
  return [
    "$PackageIdentifier = 'Notepad++.Notepad++'",
    "$PackageIdentifierPattern = 'Notepad\\+\\+\\.Notepad\\+\\+'",
    `$MinimumVersion = '${minimumVersion}'`,
    script.slice(start, end),
  ].join("\n");
}

// PowerShell startup on the CI runner can exceed the 5 second default.
// Never skip silently on CI if pwsh is missing from the runner image.
describe.skipIf(!pwshAvailable && !process.env.CI)(
  "version comparison inside the detection script (PowerShell)",
  { timeout: 20_000 },
  () => {
  const directory = mkdtempSync(path.join(tmpdir(), "winget-detect-"));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  function runPowerShell(body: string): unknown {
    const file = path.join(directory, `run-${Math.random().toString(36).slice(2)}.ps1`);
    writeFileSync(file, body);
    const output = execFileSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", file], { encoding: "utf8" });
    return JSON.parse(output);
  }

  it("orders versions exactly like the catalog comparison", () => {
    const pairs = VERSION_PAIRS.flatMap(([a, b]) => [[a, b], [b, a], [a, a]]);
    const body = [
      detectionFunctions("1.0"),
      `$pairs = '${JSON.stringify(pairs).replace(/'/g, "''")}' | ConvertFrom-Json`,
      "$results = foreach ($pair in $pairs) { [int](Compare-WinGetVersion -Left $pair[0] -Right $pair[1]) }",
      "ConvertTo-Json -InputObject @($results) -Compress",
    ].join("\n");

    const results = runPowerShell(body) as number[];
    expect(results).toEqual(pairs.map(([a, b]) => Math.sign(compareWinGetVersions(a, b))));
  });

  it("accepts the pinned version and newer versions, and rejects older or missing versions", () => {
    const cases: Array<[string, string | null, boolean]> = [
      ["8.9.9", "8.9.9", true],
      ["8.9.9", "8.9.9.0", true],
      ["8.9.9", "8.9.9.1", true],
      ["8.9.9", "9.0", true],
      ["8.9.9", "8.9.8.1", false],
      ["8.9.9", "8.9", false],
      ["8.9.9", "", false],
      ["8.9.9", null, false],
      ["157.0.8103.79", "158.0.1.2", true],
      ["157.0.8103.79", "157.0.8103.78", false],
      ["1.1", "1.1-beta", false],
    ];
    const body = cases
      .map(([minimum, installed]) =>
        [
          `$MinimumVersion = '${minimum}'`,
          `[bool](Test-WinGetVersionAtLeast -Version ${installed === null ? "$null" : `'${installed}'`})`,
        ].join("\n"),
      )
      .join("\n");
    const results = runPowerShell(
      `${detectionFunctions("0")}\n$values = & {\n${body}\n}\nConvertTo-Json -InputObject @($values) -Compress`,
    ) as boolean[];
    expect(results).toEqual(cases.map(([, , expected]) => expected));
  });

  it("reads the installed version from winget list output", () => {
    const output = [
      "Name      Id                  Version Available Source",
      "------------------------------------------------------",
      "Notepad++ Notepad++.Notepad++ 8.9.9.1 8.9.10   winget",
    ];
    const truncated = ["Notepad++ Notepad++.Notepad++ 8.9.9.1234…"];
    const missing = ["No installed package found matching input criteria."];
    const body = [
      detectionFunctions("8.9.9"),
      `$a = Get-WinGetListedVersion -Output @(${output.map((line) => `'${line}'`).join(",")})`,
      `$b = Get-WinGetListedVersion -Output @(${truncated.map((line) => `'${line}'`).join(",")})`,
      `$c = Get-WinGetListedVersion -Output @(${missing.map((line) => `'${line}'`).join(",")})`,
      "ConvertTo-Json -InputObject @($a, $b, $c) -Compress",
    ].join("\n");

    expect(runPowerShell(body)).toEqual(["8.9.9.1", null, null]);
  });

  it("ignores a winget.exe planted under ProgramData and uses the Program Files copy as SYSTEM", () => {
    const scripts = getWinGetScripts(NOTEPAD);
    for (const [label, script, endMarker] of [
      ["install", scripts.install, "$wingetCommand ="],
      ["detection", scripts.detection, "function Test-InstalledApplicationRegistry {"],
    ] as const) {
      const start = script.indexOf("function Get-WinGetExecutablePath {");
      const end = script.indexOf(endMarker, start);
      const fragment = script
        .slice(start, end)
        .replace("[System.Security.Principal.WindowsIdentity]::GetCurrent().IsSystem", "$true")
        .replace("$versionOutput = & $Path --version 2>&1", "$global:LASTEXITCODE = 0; $versionOutput = 'v1.0'");

      const sandbox = mkdtempSync(path.join(directory, `decoy-${label}-`));
      const body = [
        fragment,
        `$env:ProgramData = '${path.join(sandbox, "ProgramData").replace(/'/g, "''")}'`,
        `$env:ProgramW6432 = '${path.join(sandbox, "ProgramFiles").replace(/'/g, "''")}'`,
        "$planted = Join-Path $env:ProgramData 'Microsoft.DesktopAppInstaller'",
        "$trusted = Join-Path $env:ProgramW6432 'IntuneHydrationKit' 'WinGet'",
        "foreach ($folder in @($planted, $trusted)) {",
        "  $null = New-Item -Path $folder -ItemType Directory -Force",
        "  Set-Content -Path (Join-Path $folder 'winget.exe') -Value 'stub'",
        "}",
        "ConvertTo-Json -InputObject (Get-WinGetExecutablePath) -Compress",
      ].join("\n");

      expect(runPowerShell(body)).toBe(path.join(sandbox, "ProgramFiles", "IntuneHydrationKit", "WinGet", "winget.exe"));
    }
  });

  it("parses the full generated install, uninstall, and latest/pinned detection scripts with Windows PowerShell 5.1 compatibility", () => {
    const latestScripts = getWinGetScripts(NOTEPAD);
    const pinned = getWinGetScripts(NOTEPAD, "8.9.9");
    for (const [name, content] of [
      ["Install-WinGetPackage.ps1", pinned.install],
      ["Uninstall-WinGetPackage.ps1", pinned.uninstall],
      ["Detect-WinGetPackage-Latest.ps1", latestScripts.detection],
      ["Detect-WinGetPackage-Pinned.ps1", pinned.detection],
    ] as const) {
      const file = path.join(directory, name);
      writeFileSync(file, content);
      const output = execFileSync(
        "pwsh",
        [
          "-NoProfile",
          "-Command",
          [
            "$t = $null; $e = $null;",
            `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$t, [ref]$e);`,
            "$ternary = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.TernaryExpressionAst] }, $true)).Count;",
            "$nullCond = @($ast.FindAll({ param($n) ($n -is [System.Management.Automation.Language.MemberExpressionAst] -or $n -is [System.Management.Automation.Language.IndexExpressionAst]) -and $n.NullConditional }, $true)).Count;",
            "$ps7Kinds = @('QuestionQuestion','QuestionQuestionEquals','AndAnd','OrOr');",
            "$ps7Tokens = @($t | Where-Object { $_.Kind.ToString() -in $ps7Kinds }).Count;",
            "Write-Output \"$($e.Count),$ternary,$nullCond,$ps7Tokens\"",
          ].join(" "),
        ],
        { encoding: "utf8" },
      );
      expect(output.trim(), `${name} must parse cleanly with zero PS7-only syntax`).toBe("0,0,0,0");
    }
  });

  it("matches exact/versioned display names without matching companion apps like WebView2 or Claude Code", () => {
    const edgeDetect = getWinGetDetectionScript({
      packageIdentifier: "Microsoft.Edge",
      displayName: "Microsoft Edge",
      publisher: "Microsoft Corporation",
    });
    const fnStart = edgeDetect.indexOf("function Test-ApplicationDisplayName {");
    const fnEnd = edgeDetect.indexOf("$registryPaths = @(", fnStart);
    const fnCode = edgeDetect.slice(fnStart, fnEnd);

    const cases: Array<[string, boolean]> = [
      ["Microsoft Edge", true],
      ["Microsoft Edge  ", true],
      ["Microsoft Edge 130.0.2849.46", true],
      ["Microsoft Edge (x64)", true],
      ["Microsoft Edge - x64", true],
      ["Microsoft Edge x64", true],
      ["Microsoft Edge WebView2 Runtime", false],
      ["Microsoft Edge Update", false],
      ["Microsoft.EdgeWebView2Runtime", false],
    ];

    const body = [
      "$PackageIdentifier = 'Microsoft.Edge'",
      "$DisplayName = 'Microsoft Edge'",
      fnCode,
      `$cases = '${JSON.stringify(cases.map(([name]) => name)).replace(/'/g, "''")}' | ConvertFrom-Json`,
      "$results = foreach ($c in $cases) { [bool](Test-ApplicationDisplayName -InstalledDisplayName $c) }",
      "ConvertTo-Json -InputObject @($results) -Compress",
    ].join("\n");

    expect(runPowerShell(body)).toEqual(cases.map(([, expected]) => expected));
  });

  it("bootstraps the arm64 VC++ runtime and App Installer on ARM64, keeps x64 elsewhere, and adds the x64 runtime on fallback", () => {
    const script = getWinGetScripts(NOTEPAD).install;
    const slice = (from: string, to: string) => {
      const begin = script.indexOf(from);
      const finish = script.indexOf(to, begin + from.length);
      expect(begin).toBeGreaterThan(-1);
      expect(finish).toBeGreaterThan(begin);
      return script.slice(begin, finish);
    };
    const picker = slice("function Get-AppInstallerMsixPath {", "function Invoke-WinGetBootstrapDownload {");
    const installer = slice("function Install-VCRedist {", "$stagingRoot = ");
    const architecture = slice("$osArchitecture = ", "\n\n");
    const vcCall = "$null = Install-VCRedist -Architecture $bootstrapArchitecture";
    const selection = slice("$msixPath = Get-AppInstallerMsixPath -Path $bundleExtractPath", "\n\n");
    const logFunction = /\$null = (\S+) -Message "VC\+\+ bootstrap exited/.exec(installer)?.[1];
    expect(script).toContain(vcCall);
    expect(selection).toContain("$null = Install-VCRedist -Architecture 'x64'");
    expect(logFunction).toBeTruthy();

    const bundle = mkdtempSync(path.join(directory, "bundle-"));
    const onlyGeneric = mkdtempSync(path.join(directory, "bundle-x86-"));
    const noArm64 = mkdtempSync(path.join(directory, "bundle-no-arm64-"));
    for (const [folder, names] of [
      [bundle, ["AppInstaller_arm64.msix", "AppInstaller_x64.msix", "AppInstaller_x86.msix"]],
      [onlyGeneric, ["AppInstaller_x86.msix"]],
      [noArm64, ["AppInstaller_x64.msix", "AppInstaller_x86.msix"]],
    ] as const) {
      for (const name of names) writeFileSync(path.join(folder, name), "stub");
    }

    // [PROCESSOR_ARCHITECTURE, PROCESSOR_ARCHITEW6432, bundle folder, expected runtimes, expected package]
    const cases: Array<[string, string, string, string[], string]> = [
      ["ARM64", "", bundle, ["arm64"], "AppInstaller_arm64.msix"],
      ["x86", "ARM64", bundle, ["arm64"], "AppInstaller_arm64.msix"],
      ["AMD64", "", bundle, ["x64"], "AppInstaller_x64.msix"],
      ["x86", "AMD64", bundle, ["x64"], "AppInstaller_x64.msix"],
      ["", "", bundle, ["x64"], "AppInstaller_x64.msix"],
      ["ARM64", "", noArm64, ["arm64", "x64"], "AppInstaller_x64.msix"],
      ["ARM64", "", onlyGeneric, ["arm64", "x64"], "AppInstaller_x86.msix"],
      ["AMD64", "", onlyGeneric, ["x64"], "AppInstaller_x86.msix"],
    ];
    const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
    const body = [
      picker,
      installer,
      "function Invoke-WinGetBootstrapDownload { param($Uri, $OutFile) $script:events.Add(\"download $Uri\") }",
      "function Assert-MicrosoftSignature { param($Path) $script:events.Add(\"verify $(Split-Path -Path $Path -Leaf)\") }",
      "function Start-Process { param($FilePath, $ArgumentList, [switch]$Wait, [switch]$PassThru) $script:events.Add(\"run $(Split-Path -Path $FilePath -Leaf)\"); [pscustomobject]@{ ExitCode = 0 } }",
      `function ${logFunction} { param($Message, $Level) }`,
      `$stagingRoot = ${quote(directory)}`,
      "$results = @(",
      ...cases.map(([processor, wow, folder]) =>
        [
          "  & {",
          "    $script:events = [System.Collections.Generic.List[string]]::new()",
          `    $env:PROCESSOR_ARCHITECTURE = ${quote(processor)}`,
          `    $env:PROCESSOR_ARCHITEW6432 = ${quote(wow)}`,
          `    $bundleExtractPath = ${quote(folder)}`,
          `    ${architecture.replace(/\n/g, "\n    ")}`,
          `    ${vcCall}`,
          `    ${selection.replace(/\n/g, "\n    ")}`,
          '    "$($msixPath.Name)|$($script:events -join \',\')"',
          "  }",
        ].join("\n"),
      ),
      ")",
      "ConvertTo-Json -InputObject $results -Compress",
    ].join("\n");

    const expected = (archs: string[]) =>
      archs
        .flatMap((arch) => [
          `download https://aka.ms/vs/17/release/vc_redist.${arch}.exe`,
          `verify vc_redist.${arch}.exe`,
          `run vc_redist.${arch}.exe`,
        ])
        .join(",");
    expect(runPowerShell(body)).toEqual(
      cases.map(([, , , archs, msix]) => {
        const extra = archs.slice(1);
        const events = extra.length === 0 ? `${expected(archs)},verify ${msix}` : `${expected([archs[0]])},verify ${msix},${expected(extra)}`;
        return `${msix}|${events}`;
      }),
    );
  });

  it("bootstraps WinGet as SYSTEM after signature checks, and refuses a bad App Installer package", () => {
    const script = getWinGetScripts(NOTEPAD).install;
    const start = script.indexOf("function Get-WinGetExecutablePath {");
    const end = script.indexOf("$wingetCommand =", start);
    const fragment = script
      .slice(start, end)
      .replace("[System.Security.Principal.WindowsIdentity]::GetCurrent().IsSystem", "$true")
      .replace("$versionOutput = & $Path --version 2>&1", "$global:LASTEXITCODE = 0; $versionOutput = 'v1.0'")
      .replace(
        /    function Assert-WinGetBootstrapPathSecure \{[\s\S]*?^    \}/m,
        "    function Assert-WinGetBootstrapPathSecure {\n        param([string]$Path)\n        $script:Events.Add('assert path')\n    }",
      )
      .replace(
        /        function Protect-WinGetBootstrapPath \{[\s\S]*?^        \}/m,
        "        function Protect-WinGetBootstrapPath {\n            param([string]$Path)\n            if ((Split-Path -Path $Path -Leaf) -eq 'WinGetBootstrap.lock') {\n                $script:Events.Add('protect lock')\n            } else {\n                $script:Events.Add('protect directory')\n            }\n        }",
      );

    const source = mkdtempSync(path.join(directory, "bootstrap-src-"));
    const payload = path.join(source, "payload");
    const bundleDir = path.join(source, "bundle");
    execFileSync("pwsh", ["-NoProfile", "-Command", `
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $null = New-Item -Path '${payload.replace(/'/g, "''")}' -ItemType Directory -Force
      $null = New-Item -Path '${bundleDir.replace(/'/g, "''")}' -ItemType Directory -Force
      Set-Content -Path '${path.join(payload, "winget.exe").replace(/'/g, "''")}' -Value 'stub x64'
      [System.IO.Compression.ZipFile]::CreateFromDirectory('${payload.replace(/'/g, "''")}', '${path.join(bundleDir, "AppInstaller_x64.msix").replace(/'/g, "''")}')
      [System.IO.Compression.ZipFile]::CreateFromDirectory('${bundleDir.replace(/'/g, "''")}', '${path.join(source, "bundle.zip").replace(/'/g, "''")}')
    `]);

    const sandbox = mkdtempSync(path.join(directory, "bootstrap-root-"));
    const body = [
      fragment,
      "$script:Events = [System.Collections.Generic.List[string]]::new()",
      "$script:Signatures = @{}",
      "function Write-WinGetWrapperLog { param($Message, $Level) $script:Events.Add(\"log $Message\") }",
      "function Invoke-WebRequest {",
      "  param($Uri, $OutFile, $TimeoutSec, [switch]$UseBasicParsing)",
      "  $script:Events.Add(\"download $(Split-Path $OutFile -Leaf)\")",
      `  Copy-Item -Path '${path.join(source, "bundle.zip").replace(/'/g, "''")}' -Destination $OutFile`,
      "}",
      "function Get-AuthenticodeSignature {",
      "  param($FilePath)",
      "  $name = Split-Path $FilePath -Leaf",
      "  $script:Events.Add(\"signature $name\")",
      "  $signature = $script:Signatures[$name]",
      "  if (-not $signature) { $signature = @{ Status = 'Valid'; Subject = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US' } }",
      "  $certificate = if ($signature.Subject) { [pscustomobject]@{ Subject = $signature.Subject } }",
      "  [pscustomobject]@{ Status = $signature.Status; SignerCertificate = $certificate }",
      "}",
      "function Start-Process {",
      "  param($FilePath, $ArgumentList, [switch]$Wait, [switch]$PassThru)",
      "  $script:Events.Add(\"run $(Split-Path $FilePath -Leaf)\")",
      "  [pscustomobject]@{ ExitCode = 0 }",
      "}",
      `$env:ProgramW6432 = '${sandbox.replace(/'/g, "''")}'`,
      "$env:PROCESSOR_ARCHITECTURE = 'AMD64'",
      "$env:PROCESSOR_ARCHITEW6432 = $null",
      "$root = Join-Path $env:ProgramW6432 'IntuneHydrationKit'",
      "$wingetExe = Join-Path $root 'WinGet' 'winget.exe'",
      "$resolved = Get-WinGetExecutablePath",
      "$ok = [ordered]@{",
      "  resolved = $resolved",
      "  events = @($script:Events | Where-Object { $_ -notlike 'log *' })",
      "  stagingGone = -not (Test-Path (Join-Path $root 'WinGetBootstrap'))",
      "  winget = (Get-Content -Path $wingetExe)",
      "}",
      "Remove-Item -Path (Join-Path $root 'WinGet') -Recurse -Force",
      "$script:Events.Clear()",
      "$script:Signatures['AppInstaller_x64.msix'] = @{ Status = 'NotSigned'; Subject = $null }",
      "$failed = $false",
      "try { $null = Get-WinGetExecutablePath } catch { $failed = $_.Exception.Message -match 'valid Microsoft signature' }",
      "$bad = [ordered]@{",
      "  failed = $failed",
      "  wingetMissing = -not (Test-Path $wingetExe)",
      "  stagingGone = -not (Test-Path (Join-Path $root 'WinGetBootstrap'))",
      "}",
      "ConvertTo-Json -InputObject @{ ok = $ok; bad = $bad } -Compress -Depth 5",
    ].join("\n");

    expect(runPowerShell(body)).toEqual({
      ok: {
        resolved: path.join(sandbox, "IntuneHydrationKit", "WinGet", "winget.exe"),
        events: [
          "assert path",
          "assert path",
          "assert path",
          "assert path",
          "assert path",
          "assert path",
          "assert path",
          "protect lock",
          "assert path",
          "assert path",
          "assert path",
          "assert path",
          "assert path",
          "download vc_redist.x64.exe",
          "signature vc_redist.x64.exe",
          "run vc_redist.x64.exe",
          "download Microsoft.DesktopAppInstaller.msixbundle",
          "signature Microsoft.DesktopAppInstaller.msixbundle",
          "signature AppInstaller_x64.msix",
          "assert path",
          "assert path",
          "assert path",
          "assert path",
        ],
        stagingGone: true,
        winget: "stub x64",
      },
      bad: {
        failed: true,
        wingetMissing: true,
        stagingGone: true,
      },
    });
  });

  it("waits for another bootstrap lock holder and then uses the WinGet that holder installed", () => {
    const script = getWinGetScripts(NOTEPAD).install;
    const start = script.indexOf("function Get-WinGetExecutablePath {");
    const end = script.indexOf("$wingetCommand =", start);
    const fragment = script
      .slice(start, end)
      .replace("[System.Security.Principal.WindowsIdentity]::GetCurrent().IsSystem", "$true")
      .replace("$versionOutput = & $Path --version 2>&1", "$global:LASTEXITCODE = 0; $versionOutput = 'v1.0'")
      .replace(
        /    function Assert-WinGetBootstrapPathSecure \{[\s\S]*?^    \}/m,
        "    function Assert-WinGetBootstrapPathSecure {\n        param([string]$Path)\n        $script:Events.Add('assert path')\n    }",
      )
      .replace(
        /        function Protect-WinGetBootstrapPath \{[\s\S]*?^        \}/m,
        "        function Protect-WinGetBootstrapPath {\n            param([string]$Path)\n            if ((Split-Path -Path $Path -Leaf) -eq 'WinGetBootstrap.lock') {\n                $script:Events.Add('protect lock')\n            } else {\n                $script:Events.Add('protect directory')\n            }\n        }",
      );

    const sandbox = mkdtempSync(path.join(directory, "lock-root-"));
    const body = [
      fragment,
      "$script:Events = [System.Collections.Generic.List[string]]::new()",
      "function Write-WinGetWrapperLog { param($Message, $Level) }",
      "function Invoke-WebRequest { param($Uri, $OutFile, $TimeoutSec, [switch]$UseBasicParsing) $script:Events.Add('download') }",
      `$env:ProgramW6432 = '${sandbox.replace(/'/g, "''")}'`,
      "$root = Join-Path $env:ProgramW6432 'IntuneHydrationKit'",
      "$null = New-Item -Path $root -ItemType Directory -Force",
      "$wingetExe = Join-Path $root 'WinGet' 'winget.exe'",
      "$lockPath = Join-Path $root 'WinGetBootstrap.lock'",
      "$script:OtherLock = [System.IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')",
      "function Start-Sleep {",
      "  param($Seconds)",
      "  $script:Events.Add('wait')",
      "  $wingetDirectory = Split-Path -Path $wingetExe",
      "  if (-not (Test-Path -Path $wingetDirectory)) { $null = New-Item -Path $wingetDirectory -ItemType Directory -Force }",
      "  Set-Content -Path $wingetExe -Value 'stub'",
      "  $script:OtherLock.Dispose()",
      "}",
      "try {",
      "  $resolved = Get-WinGetExecutablePath",
      "} finally {",
      "  $script:OtherLock.Dispose()",
      "}",
      "ConvertTo-Json -InputObject @{ resolved = $resolved; downloads = @($script:Events | Where-Object { $_ -eq 'download' }); wait = ($script:Events -contains 'wait'); protect = ($script:Events -contains 'protect lock') } -Compress",
    ].join("\n");

    expect(runPowerShell(body)).toEqual({
      resolved: path.join(sandbox, "IntuneHydrationKit", "WinGet", "winget.exe"),
      downloads: [],
      wait: true,
      protect: true,
    });
  });

  it("refuses a bootstrap path that a standard user can write", () => {
    const script = getWinGetScripts(NOTEPAD).install;
    const sidStart = script.indexOf("function Test-WinGetBootstrapPrivilegedSid {");
    const sidEnd = script.indexOf("function Assert-WinGetBootstrapPathSecure {", sidStart);
    const assertStart = sidEnd;
    const assertEnd = script.indexOf("function Install-WinGetSystemBootstrap {", assertStart);
    expect(sidStart).toBeGreaterThan(-1);
    expect(assertEnd).toBeGreaterThan(assertStart);

    const sandbox = mkdtempSync(path.join(directory, "writable-bootstrap-"));
    const body = [
      script.slice(sidStart, sidEnd),
      script.slice(assertStart, assertEnd),
      `$path = '${sandbox.replace(/'/g, "''")}'`,
      "$savedOs = $env:OS",
      "$env:OS = 'Windows_NT'",
      "if (-not (Get-Command -Name Get-Acl -ErrorAction SilentlyContinue)) {",
      "  function Get-Acl { param($Path) }",
      "}",
      "function Test-Path { param($Path) $true }",
      "function Get-Item { param($Path, [switch]$Force) [pscustomobject]@{ PSIsContainer = $true } }",
      "$script:MockRights = [int]0x001301BF",
      "$script:MockPropagation = 0",
      "function Get-Acl {",
      "  param($Path)",
      "  $acl = [pscustomobject]@{}",
      "  $acl | Add-Member -MemberType ScriptMethod -Name GetOwner -Value {",
      "    param($Type)",
      "    [pscustomobject]@{ Value = 'S-1-5-18' }",
      "  }",
      "  $acl | Add-Member -MemberType ScriptMethod -Name GetAccessRules -Value {",
      "    param($IncludeExplicit, $IncludeInherited, $Type)",
      "    @(",
      "      [pscustomobject]@{",
      "        AccessControlType = 0",
      "        PropagationFlags  = $script:MockPropagation",
      "        IdentityReference = [pscustomobject]@{ Value = 'S-1-5-32-545' }",
      "        FileSystemRights  = $script:MockRights",
      "      }",
      "    )",
      "  }",
      "  return $acl",
      "}",
      "$results = [ordered]@{}",
      "try {",
      "  try { Assert-WinGetBootstrapPathSecure -Path $path; $results.modify = $false } catch { $results.modify = $_.Exception.Message -match 'can be written by' }",
      "  foreach ($genericRights in @([int]0x40000000, [int]0x10000000)) {",
      "    $script:MockRights = $genericRights",
      "    $script:MockPropagation = 0",
      "    try { Assert-WinGetBootstrapPathSecure -Path $path; $results[\"generic$genericRights\"] = $false } catch { $results[\"generic$genericRights\"] = $_.Exception.Message -match 'can be written by' }",
      "  }",
      "  $script:MockRights = [int]0x001301BF",
      "  $script:MockPropagation = 2",
      "  try { Assert-WinGetBootstrapPathSecure -Path $path; $results.inheritOnly = $false } catch { $results.inheritOnly = $_.Exception.Message -match 'can be written by' }",
      "} finally {",
      "  $env:OS = $savedOs",
      "}",
      "ConvertTo-Json -InputObject $results -Compress",
    ].join("\n");

    expect(runPowerShell(body)).toEqual({
      modify: true,
      generic1073741824: true,
      generic268435456: true,
      inheritOnly: true,
    });
  });
},
);
