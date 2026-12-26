$ErrorActionPreference = 'Stop'
$server = 'riegar-mysql-ohio.c5q42ay6sp2f.us-east-2.rds.amazonaws.com'
$tcp = [Net.Sockets.TcpClient]::new()
try {
    $connect = $tcp.ConnectAsync($server, 3306)
    if (!$connect.Wait(6000)) { throw 'RDS no responde desde esta red. Usá la conexión administrativa autorizada.' }
} finally {
    $tcp.Dispose()
}

$ca = (Invoke-WebRequest 'https://truststore.pki.rds.amazonaws.com/us-east-2/us-east-2-bundle.pem' -UseBasicParsing -TimeoutSec 20).Content
if ($ca -is [byte[]]) { $ca = [Text.Encoding]::UTF8.GetString($ca) }
$admin = Read-Host 'Clave vigente del administrador de RDS' -AsSecureString
$runtime = Read-Host 'Nueva clave del usuario QA (24 caracteres como mínimo). Conservála para Render' -AsSecureString
$originalEncoding = $OutputEncoding
try {
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    $payload = @{
        adminPassword = [Net.NetworkCredential]::new('', $admin).Password
        runtimePassword = [Net.NetworkCredential]::new('', $runtime).Password
        ca = $ca
    } | ConvertTo-Json -Compress
    $payload | & node.exe (Join-Path $PSScriptRoot 'provision-qa.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'QA todavía no está verificado.' }
} finally {
    $OutputEncoding = $originalEncoding
    $payload = $null
    $admin.Dispose()
    $runtime.Dispose()
}
