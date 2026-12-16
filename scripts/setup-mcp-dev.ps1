$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$HookSrc = Join-Path $PSScriptRoot "hooks\post-commit"
$HookDst = Join-Path $RepoRoot ".git\hooks\post-commit"

if (Test-Path (Join-Path $RepoRoot ".git\hooks")) {
    $HookText = ([System.IO.File]::ReadAllText($HookSrc)) -replace "`r`n", "`n"
    [System.IO.File]::WriteAllText($HookDst, $HookText, [System.Text.UTF8Encoding]::new($false))
    Write-Host "Installed Git post-commit hook -> $HookDst"
}

Write-Host "Building staged release binary (target\release\bloxd.exe)..."
Push-Location $RepoRoot
try {
    cargo build --release -p bloxd-cli --bin bloxd
    if ($LASTEXITCODE -ne 0) {
        throw "cargo build --release -p bloxd-cli --bin bloxd failed with exit code $LASTEXITCODE"
    }

    Write-Host "Installing global shadow-copy MCP shim (bloxd-mcp.exe)..."
    cargo install --path "crates/bloxd-cli" --bin bloxd-mcp --force
    if ($LASTEXITCODE -ne 0) {
        throw "cargo install --bin bloxd-mcp failed with exit code $LASTEXITCODE"
    }
} finally {
    Pop-Location
}

Write-Host "Ready. Point your MCP config at command: 'bloxd-mcp' with args: ['mcp']."
