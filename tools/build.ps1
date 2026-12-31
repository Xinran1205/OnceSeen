[CmdletBinding()]
param([switch] $TestBuild)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $root
try {
    $python = Join-Path $root '.venv\Scripts\python.exe'
    $extension = Join-Path $root 'extension\dist'
    foreach ($file in @($python, 'native\main.py', "$extension\manifest.json")) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "Missing $file. Prepare the virtual environment and build the extension first."
        }
    }

    # Never give PyInstaller an existing output directory to remove.
    $local = Join-Path $root '.local'
    $outputName = if ($TestBuild) { 'lab' } else { 'dist' }
    $dist = Join-Path $local $outputName
    $product = Join-Path $dist 'OnceSeen'
    $stamp = '.onceseen-build'
    foreach ($dir in @($local, $dist, $product, $extension)) {
        if ((Test-Path -LiteralPath $dir) -and
            ((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Refusing linked directory: $dir"
        }
    }
    if ((Test-Path -LiteralPath $product) -and
        -not (Test-Path -LiteralPath "$product\$stamp" -PathType Leaf)) {
        throw 'Output directory contains an unknown build. Move it aside first.'
    }
    [void][IO.Directory]::CreateDirectory($dist)
    $stage = Join-Path $local ('build-' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($stage)
    $argsForBuild = @(
        '-m', 'PyInstaller', '--onedir', '--console', '--noupx', '--name', 'OnceSeen',
        '--distpath', "$stage\dist", '--workpath', "$stage\work", '--specpath', $stage,
        '--paths', 'native'
    )
    if ($TestBuild) {
        $argsForBuild += @('--add-data', ((Resolve-Path -LiteralPath 'tests\lab.flag').Path + ':.'))
    }
    & $python @argsForBuild 'native\main.py'
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed ($LASTEXITCODE)" }

    $bundle = Join-Path $stage 'dist\OnceSeen'
    if (-not (Test-Path -LiteralPath "$bundle\OnceSeen.exe" -PathType Leaf) -or
        (Test-Path -LiteralPath "$bundle\_internal\lab.flag") -ne $TestBuild.IsPresent) {
        throw 'Unexpected bundle or lab marker.'
    }
    Copy-Item -LiteralPath $extension -Destination "$bundle\extension" -Recurse
    $kind = if ($TestBuild) { 'test-only' } else { 'installable' }
    Set-Content -LiteralPath "$bundle\$stamp" -Value $kind -Encoding ascii

    # A locked or interrupted build leaves the previous bundle usable.
    $prior = Join-Path $stage 'previous'
    if (Test-Path -LiteralPath $product) { [IO.Directory]::Move($product, $prior) }
    try {
        [IO.Directory]::Move($bundle, $product)
    } catch {
        if (Test-Path -LiteralPath $prior) { [IO.Directory]::Move($prior, $product) }
        throw
    }
    Write-Output "Built $kind bundle: $product\OnceSeen.exe"
    # Only remove this invocation's temporary work. Keep a previous bundle intact.
    $work = (Resolve-Path -LiteralPath "$stage\work").Path
    if ($work -eq (Join-Path $stage 'work') -and (Split-Path -Parent $stage) -eq $local) {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
} finally {
    Pop-Location
}
