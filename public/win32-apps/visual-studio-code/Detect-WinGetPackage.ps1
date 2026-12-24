$PackageIdentifier = 'Microsoft.VisualStudioCode'
$PackageIdentifierPattern = 'Microsoft\.VisualStudioCode'
$DisplayName = 'Visual Studio Code'
$Publisher = 'Microsoft Corporation'

function Write-WinGetDetectionLog {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [string]$Message,

        [Parameter()]
        [ValidateSet('INFO', 'WARN', 'ERROR')]
        [string]$Level = 'INFO'
    )

    Write-Verbose "[$Level] $Message"
}

function Get-WinGetExecutablePath {
    [CmdletBinding()]
    param()

    # SYSTEM runs winget.exe and the VC++ installer from here, so the folder must not be writable by
    # standard users. ProgramData and Windows\Temp let them create folders; Program Files does not.
    # ProgramW6432 is the 64-bit Program Files when a 32-bit host runs the script.
    $programFilesRoot = @($env:ProgramW6432, $env:ProgramFiles, 'C:\Program Files') |
        Where-Object { -not [string]::IsNullOrWhiteSpace($_) } |
        Select-Object -First 1
    $hydrationRoot = Join-Path -Path $programFilesRoot -ChildPath 'IntuneHydrationKit'
    $machineWingetRoot = Join-Path -Path $hydrationRoot -ChildPath 'WinGet'
    $machineWingetExe = Join-Path -Path $machineWingetRoot -ChildPath 'winget.exe'
    $isSystem = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name -eq 'NT AUTHORITY\SYSTEM'

    function Test-WinGetExecutable {
        param(
            [Parameter(Mandatory)]
            [string]$Path
        )

        if (-not (Test-Path -Path $Path -PathType Leaf)) {
            return $false
        }

        try {
            $versionOutput = & $Path --version 2>&1
            return $LASTEXITCODE -eq 0 -or $versionOutput -match 'v?\d+\.\d+'
        } catch {
            return $false
        }
    }

    function Get-UserWinGetExecutablePath {
        [CmdletBinding()]
        param()

        $command = Get-Command -Name 'winget.exe' -ErrorAction SilentlyContinue
        if ($command -and -not [string]::IsNullOrWhiteSpace($command.Source) -and (Test-WinGetExecutable -Path $command.Source)) {
            return $command.Source
        }

        $searchPatterns = [System.Collections.Generic.List[string]]::new()

        if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
            $searchPatterns.Add((Join-Path -Path $env:LOCALAPPDATA -ChildPath 'Microsoft\WindowsApps\winget.exe'))
        }

        if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
            $searchPatterns.Add((Join-Path -Path $env:ProgramFiles -ChildPath 'WindowsApps\Microsoft.DesktopAppInstaller_*__8wekyb3d8bbwe\winget.exe'))
        }

        if (-not [string]::IsNullOrWhiteSpace(${env:ProgramFiles(x86)})) {
            $searchPatterns.Add((Join-Path -Path ${env:ProgramFiles(x86)} -ChildPath 'WindowsApps\Microsoft.DesktopAppInstaller_*__8wekyb3d8bbwe\winget.exe'))
        }

        foreach ($pattern in $searchPatterns) {
            if ([string]::IsNullOrWhiteSpace($pattern)) {
                continue
            }

            $candidateFiles = @(Get-ChildItem -Path $pattern -File -ErrorAction SilentlyContinue | Sort-Object -Property FullName -Descending)
            if ($candidateFiles.Count -gt 0 -and (Test-WinGetExecutable -Path $candidateFiles[0].FullName)) {
                return $candidateFiles[0].FullName
            }
        }

        return $null
    }

    if (-not $isSystem) {
        $userWingetExe = Get-UserWinGetExecutablePath
        if (-not [string]::IsNullOrWhiteSpace($userWingetExe)) {
            return $userWingetExe
        }

        if (Test-WinGetExecutable -Path $machineWingetExe) {
            return $machineWingetExe
        }

        return $null
    }

    if (Test-WinGetExecutable -Path $machineWingetExe) {
        return $machineWingetExe
    }

    return $null
}

function Test-InstalledApplicationRegistry {
    [CmdletBinding()]
    param()

    function Test-ApplicationPublisher {
        [CmdletBinding()]
        param(
            [Parameter()]
            [string]$InstalledPublisher
        )

        if ([string]::IsNullOrWhiteSpace($Publisher)) {
            return $true
        }

        if ([string]::IsNullOrWhiteSpace($InstalledPublisher)) {
            return $false
        }

        return $InstalledPublisher.IndexOf($Publisher, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
    }

    function Test-ApplicationDisplayName {
        [CmdletBinding()]
        param(
            [Parameter(Mandatory)]
            [string]$InstalledDisplayName
        )

        $namePatterns = @($PackageIdentifier)
        if (-not [string]::IsNullOrWhiteSpace($DisplayName)) {
            $namePatterns += $DisplayName
        }

        $normalizedInstalledName = $InstalledDisplayName.Trim()

        foreach ($namePattern in $namePatterns) {
            if ([string]::IsNullOrWhiteSpace($namePattern)) {
                continue
            }

            $normalizedPattern = $namePattern.Trim()

            if ($normalizedInstalledName.Equals($normalizedPattern, [System.StringComparison]::OrdinalIgnoreCase)) {
                return $true
            }

            if ($normalizedInstalledName.StartsWith($normalizedPattern, [System.StringComparison]::OrdinalIgnoreCase)) {
                $suffix = $normalizedInstalledName.Substring($normalizedPattern.Length)
                if ($suffix -match '^(?:\s+\(|\s+(?:v|ver(?:sion)?|release)?\s*\d|\s+-\s+(?:v?\d|x64|x86|arm64|64-bit|32-bit)\b|\s+(?:x64|x86|arm64|64-bit|32-bit)\s*$)') {
                    return $true
                }
            }
        }

        return $false
    }

    $registryPaths = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )

    foreach ($registryPath in $registryPaths) {
        $applications = Get-ItemProperty -Path $registryPath -ErrorAction SilentlyContinue
        foreach ($application in $applications) {
            if ([string]::IsNullOrWhiteSpace($application.DisplayName)) {
                continue
            }

            if (-not (Test-ApplicationPublisher -InstalledPublisher $application.Publisher)) {
                continue
            }

            if (Test-ApplicationDisplayName -InstalledDisplayName $application.DisplayName) {
                Write-WinGetDetectionLog -Message "Detected '$($application.DisplayName)' from uninstall registry."
                return $true
            }
        }
    }

    return $false
}

$wingetDetected = $false
try {
    $Winget = Get-WinGetExecutablePath
    if (-not [string]::IsNullOrWhiteSpace($Winget)) {
        $installed = & $Winget list --id "$PackageIdentifier" --exact --accept-source-agreements 2>&1
        if ($LASTEXITCODE -eq 0 -and ($installed -match "(?:^|\s)$PackageIdentifierPattern(?:\s|$)")) {
            $wingetDetected = $true
        }
    }
} catch {
    Write-WinGetDetectionLog -Message "WinGet detection unavailable ($($_.Exception.Message)); falling back to uninstall registry." -Level 'WARN'
}

if ($wingetDetected) {
    Write-Output "$PackageIdentifier is installed"
    exit 0
} elseif (Test-InstalledApplicationRegistry) {
    Write-Output "$PackageIdentifier is installed"
    exit 0
} else {
    Write-Output "$PackageIdentifier is not installed"
    exit 1
}
