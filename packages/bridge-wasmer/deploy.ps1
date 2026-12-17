param(
    [ValidateSet('patch', 'minor', 'major', 'none')]
    [string]$Bump = 'patch',
    [switch]$UpdateVendor,
    [switch]$SkipWebBuild,
    [switch]$WhatIf
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir '..\..')
$WebDist = Join-Path $RepoRoot 'packages\web\dist'
$StaticWeb = Join-Path $ScriptDir 'static_web'
$TomlPath = Join-Path $ScriptDir 'wasmer.toml'
$AppYamlPath = Join-Path $ScriptDir 'app.yaml'

try {
    if (-not $SkipWebBuild) {
        Write-Host '[INFO] Membangun paket common & web...'
        if (-not $WhatIf) {
            Push-Location $RepoRoot
            try {
                npm --workspace=@nextprintshare/common run build
                if ($LASTEXITCODE -ne 0) { throw 'Gagal build @nextprintshare/common' }
                npm --workspace=@nextprintshare/web run build
                if ($LASTEXITCODE -ne 0) { throw 'Gagal build @nextprintshare/web' }
            } finally {
                Pop-Location
            }
        }
    }

    if ((Test-Path $WebDist)) {
        Write-Host "[INFO] Menyalin aset frontend dari $WebDist ke $StaticWeb..."
        if (-not $WhatIf) {
            if ((Test-Path $StaticWeb)) {
                Remove-Item -Path $StaticWeb -Recurse -Force
            }
            Copy-Item -Path $WebDist -Destination $StaticWeb -Recurse -Force
        }
    } else {
        Write-Warning "Folder $WebDist belum tersedia. Jalankan tanpa -SkipWebBuild terlebih dahulu."
    }

    if ($UpdateVendor) {
        Write-Host '[INFO] Memasang dependensi Python ke folder vendor/...'
        $ReqPath = Join-Path $ScriptDir 'requirements.txt'
        $VendorDir = Join-Path $ScriptDir 'vendor'
        if (-not $WhatIf) {
            python -m pip install -r $ReqPath --target $VendorDir --upgrade
            if ($LASTEXITCODE -ne 0) { throw 'Gagal memasang paket Python ke vendor/' }
        }
    }

    if ($Bump -ne 'none' -and (Test-Path $TomlPath)) {
        $toml = Get-Content $TomlPath -Raw
        if ($toml -match 'version\s*=\s*"(\d+)\.(\d+)\.(\d+)"') {
            $maj = [int]$matches[1]
            $min = [int]$matches[2]
            $pat = [int]$matches[3]
            if ($Bump -eq 'patch') { $pat++ }
            elseif ($Bump -eq 'minor') { $min++; $pat = 0 }
            elseif ($Bump -eq 'major') { $maj++; $min = 0; $pat = 0 }
            $newVer = "$maj.$min.$pat"
            Write-Host "[INFO] Menaikkan versi wasmer.toml ke $newVer"
            if (-not $WhatIf) {
                $updatedToml = $toml -replace 'version\s*=\s*"[^"]+"', "version = `"$newVer`""
                Set-Content -Path $TomlPath -Value $updatedToml -Encoding UTF8
            }
        }
    }

    if (-not (Test-Path $AppYamlPath)) {
        Write-Warning 'File app.yaml belum dibuat. Salin app.yaml.example menjadi app.yaml lalu isi owner, BRIDGE_SECRET, dan DB_* Anda.'
        exit 0
    }

    if ($WhatIf) {
        Write-Host '[OK] Mode WhatIf selesai tanpa publish/deploy.'
        exit 0
    }

    Push-Location $ScriptDir
    try {
        Write-Host '[INFO] Menjalankan wasmer publish...'
        wasmer publish
        if ($LASTEXITCODE -ne 0) { throw 'wasmer publish gagal' }

        Write-Host '[INFO] Menjalankan wasmer deploy...'
        wasmer deploy
        if ($LASTEXITCODE -ne 0) { throw 'wasmer deploy gagal' }
    } finally {
        Pop-Location
    }

    Write-Host '[OK] Deployment NextPrintShare Wasmer Bridge selesai.'
    exit 0
} catch {
    Write-Error "Error: $_"
    exit 1
}
