param(
  [int]$Port = 3000,
  [string]$JavaRelease = "25",
  [int]$MaxConcurrentRuns = 4
)

$env:PORT = "$Port"
$env:JAVA_RELEASE = $JavaRelease
$env:MAX_CONCURRENT_RUNS = "$MaxConcurrentRuns"

if (-not (Test-Path "lib\junit-platform-console-standalone.jar")) {
  Write-Warning "No se encontro lib\junit-platform-console-standalone.jar. Descargalo una sola vez con internet y colocalo en lib\."
}

if (-not (Test-Path "web\dist\index.html")) {
  Write-Host "Compilando aplicacion..." -ForegroundColor Cyan
  npm run build
}

Write-Host "Iniciando servidor LAN en puerto $Port..." -ForegroundColor Green
npm start
