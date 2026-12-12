$ErrorActionPreference = 'Stop'

$compiler = (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
if (-not $compiler) {
    $compiler = @(
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
        "$env:LocalAppData\Programs\Inno Setup 6\ISCC.exe"
    ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $compiler) { throw 'Install Inno Setup 6.3 or later to build the installer.' }
if (-not (Get-Command cargo,rustc -ErrorAction SilentlyContinue | Measure-Object | Where-Object Count -eq 2)) {
    throw 'Install Rust on the build PC. Users of the finished installer do not need Rust.'
}

Push-Location $PSScriptRoot
try {
    $rustInfo = & rustc -vV
    if ($LASTEXITCODE -ne 0) { throw 'Could not identify the active Rust toolchain.' }
    $target = ($rustInfo | Select-String '^host: (x86_64-pc-windows-(gnu|msvc))$').Matches.Groups[1].Value
    if (-not $target) { throw 'Use an x64 Windows Rust toolchain to build this installer.' }

    $metadata = & cargo metadata --format-version 1 --no-deps --locked | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the app version.' }
    $version = ($metadata.packages | Where-Object name -eq 'lattemusic').version
    $targetDir = Join-Path $PSScriptRoot 'target'
    $buildArgs = @('build', '--release', '--locked', '--features', 'desktop', '--target-dir', $targetDir, '--message-format=json')
    if ($target -eq 'x86_64-pc-windows-msvc') {
        $buildArgs += @('--config', 'target.x86_64-pc-windows-msvc.rustflags=["-C","target-feature=+crt-static"]')
    }
    & cargo @buildArgs | ForEach-Object {
        $message = $_ | ConvertFrom-Json
        if ($message.reason -eq 'compiler-message') {
            Write-Host $message.message.rendered -NoNewline
        } elseif ($message.reason -eq 'build-script-executed' -and $message.package_id -match '[#/ ]webview2-com-sys[@# ]') {
            $loader = Join-Path $message.out_dir 'x64\WebView2Loader.dll'
        } elseif ($message.reason -eq 'compiler-artifact' -and $message.target.name -eq 'lattemusic' -and $message.executable) {
            $binary = $message.executable
        }
    }
    if ($LASTEXITCODE -ne 0) { throw 'Latte Music desktop build failed.' }
    if (-not $binary -or -not $loader -or -not (Test-Path -LiteralPath $loader -PathType Leaf)) {
        throw 'Could not locate the built app and its WebView2 loader.'
    }

    & $compiler "/DAppVersion=$version" "/DAppBinary=$binary" "/DWebViewLoader=$loader" 'installer\latte-music.iss'
    if ($LASTEXITCODE -ne 0) { throw 'Inno Setup compilation failed.' }
    Write-Host "Installer ready: $(Join-Path $PSScriptRoot 'dist\LatteMusic-Setup-x64.exe')"
} finally {
    Pop-Location
}
