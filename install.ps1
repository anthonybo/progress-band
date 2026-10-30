# Install or update progress-band for Claude Code (Windows PowerShell):
#
#     irm https://raw.githubusercontent.com/anthonybo/progress-band/main/install.ps1 | iex
#
# Adds this repo as a plugin marketplace, installs the plugin for your user (every project, every session),
# creates the folder Claude writes progress files to (%USERPROFILE%\.cache\progress-band), and allows Claude
# to write there without asking (one permission rule: written into a new settings file, or printed for you to
# add to an existing one). Running it again updates to the latest version and adds nothing twice.
$ErrorActionPreference = 'Stop'

$Repo = 'anthonybo/progress-band'
$Name = 'progress-band'

function Say($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }

if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
    Write-Host "error: the 'claude' command is not on your PATH. Install Claude Code first: https://claude.com/claude-code" -ForegroundColor Red
    return
}

function Invoke-Claude([string[]]$ClaudeArgs) {
    & claude @ClaudeArgs
    if ($LASTEXITCODE -ne 0) { throw "claude $($ClaudeArgs -join ' ') failed (exit $LASTEXITCODE)" }
}

$markets = (& claude plugin marketplace list --json 2>$null) -join "`n"
if ($markets -match "`"name`":\s*`"$Name`"") {
    Say "updating the $Name marketplace"
    Invoke-Claude @('plugin', 'marketplace', 'update', $Name)
} else {
    Say "adding the $Name marketplace ($Repo)"
    Invoke-Claude @('plugin', 'marketplace', 'add', $Repo)
}

$plugins = (& claude plugin list --json 2>$null) -join "`n"
if ($plugins -match "`"id`":\s*`"$Name@$Name`"") {
    Say 'updating the plugin'
    Invoke-Claude @('plugin', 'update', "$Name@$Name")
} else {
    Say 'installing the plugin'
    Invoke-Claude @('plugin', 'install', "$Name@$Name")
}

$dir = Join-Path (Join-Path $env:USERPROFILE '.cache') 'progress-band'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

# Claude Code asks before every write outside the project, so the band's folder is allowed once, here.
# (Not ~/.claude/progress: writes under ~/.claude are refused as sensitive, and no rule lifts that.)
$config = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE '.claude' }
$settingsPath = Join-Path $config 'settings.json'
# One Edit rule: Edit rules cover every file-editing tool, Write included.
$rule = 'Edit(~/.cache/progress-band/**)'
# An existing settings file is never rewritten here: a ConvertFrom-Json / ConvertTo-Json round trip re-escapes
# and reformats the whole file (and dates, under PowerShell 7), so only a missing or empty file is written.
$utf8 = New-Object System.Text.UTF8Encoding $false
$raw = if (Test-Path $settingsPath) { [System.IO.File]::ReadAllText($settingsPath, $utf8) } else { '' }
if ($raw.Contains("`"$rule`"")) {
    Say "the permission rule is already in $settingsPath"
} elseif (-not $raw.Trim()) {
    Say "allowing Claude to write to $dir (one rule in a new $settingsPath)"
    New-Item -ItemType Directory -Force -Path $config | Out-Null
    [System.IO.File]::WriteAllText($settingsPath, "{`n  `"permissions`": {`n    `"allow`": [`"$rule`"]`n  }`n}`n", $utf8)
} else {
    Say "your settings were not changed"
    Write-Host ""
    Write-Host "  Add this rule to `"permissions`" > `"allow`" in $settingsPath"
    Write-Host "  so Claude can update the band without asking each time:"
    Write-Host ""
    Write-Host "      `"$rule`""
}

Say 'done'
Write-Host ""
Write-Host "  progress-band is installed. New Claude Code sessions show the band; in a session that is"
Write-Host "  already open, run /reload-plugins."
Write-Host ""
Write-Host "  Claude now writes progress files to $dir\<session id>\"
Write-Host "  on its own when it starts multi-step work. /progress hides or shows the band."
