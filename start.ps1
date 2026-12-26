param([int]$Port = 8000)
$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$pythonPath = Join-Path $projectRoot '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $pythonPath)) {
    throw '请先按 README.md 创建 Python 虚拟环境并安装 requirements.txt。'
}
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'dist\index.html'))) {
    throw '请先在此目录运行 npm install 和 npm run build。'
}
$configPath = Join-Path $projectRoot '.env'
if (Test-Path -LiteralPath $configPath) {
    foreach ($line in Get-Content -LiteralPath $configPath -Encoding utf8) {
        if ($line -match '^\s*((?:VIDEO|CANVAS_AGENT)_[A-Z_]+)\s*=(.*)$') {
            $settingName = $Matches[1]
            $settingValue = $Matches[2].Trim()
            if (($settingValue.StartsWith('"') -and $settingValue.EndsWith('"')) -or ($settingValue.StartsWith("'") -and $settingValue.EndsWith("'"))) {
                $settingValue = $settingValue.Substring(1, $settingValue.Length - 2)
            }
            [Environment]::SetEnvironmentVariable($settingName, $settingValue, 'Process')
        }
    }
}
Push-Location $projectRoot
try {
    & $pythonPath -m uvicorn backend.main:app --host 127.0.0.1 --port $Port
} finally {
    Pop-Location
}
