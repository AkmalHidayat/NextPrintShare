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
$StaticIndex = Join-Path $StaticWeb 'index.html'
$TomlPath = Join-Path $ScriptDir 'wasmer.toml'
$AppYamlPath = Join-Path $ScriptDir 'app.yaml'

try {
    if (-not $WhatIf -and -not (Test-Path $AppYamlPath)) {
        throw 'File app.yaml belum dibuat. Salin app.yaml.example menjadi app.yaml lalu isi owner, BRIDGE_SECRET, dan DB_* Anda sebelum deploy.'
    }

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

    if (Test-Path $WebDist) {
        Write-Host "[INFO] Menyalin aset frontend dari $WebDist ke $StaticWeb..."
        if (-not $WhatIf) {
            if (Test-Path $StaticWeb) {
                Remove-Item -Path $StaticWeb -Recurse -Force
            }
            Copy-Item -Path $WebDist -Destination $StaticWeb -Recurse -Force
        }
    } elseif ($SkipWebBuild) {
        if (-not (Test-Path $StaticIndex)) {
            throw "Mode -SkipWebBuild digunakan, tetapi $StaticIndex belum tersedia dan $WebDist tidak ditemukan. Jalankan tanpa -SkipWebBuild terlebih dahulu."
        }
        Write-Host "[INFO] Menggunakan bundle existing di $StaticWeb."
    } else {
        throw "Folder $WebDist tidak ditemukan setelah build web."
    }

    if ($UpdateVendor) {
        Write-Host '[INFO] Membersihkan dan memasang ulang dependensi Python ke folder vendor/...'
        $ReqPath = Join-Path $ScriptDir 'requirements.txt'
        $VendorDir = Join-Path $ScriptDir 'vendor'
        if (-not $WhatIf) {
            if (Test-Path $VendorDir) {
                Remove-Item -Path $VendorDir -Recurse -Force
            }
            New-Item -ItemType Directory -Path $VendorDir -Force | Out-Null
            python -m pip install -r $ReqPath --target $VendorDir --upgrade
            if ($LASTEXITCODE -ne 0) { throw 'Gagal memasang paket Python ke vendor/' }
        }
    }

    if ($Bump -ne 'none' -and (Test-Path $TomlPath)) {
        $toml = [System.IO.File]::ReadAllText($TomlPath, [System.Text.Encoding]::UTF8)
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
                $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
                [System.IO.File]::WriteAllText($TomlPath, $updatedToml, $utf8NoBom)
            }
        }
    }

    if ($WhatIf) {
        if (-not (Test-Path $AppYamlPath)) {
            Write-Warning 'File app.yaml belum ada (dilewati pada mode -WhatIf).'
        }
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
