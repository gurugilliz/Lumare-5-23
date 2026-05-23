$ports = 3000,3001,3002,3003,3004,3005,8000
$conns = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ports -contains $_.LocalPort }
foreach ($c in $conns) {
    try {
        $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        Write-Host "Port $($c.LocalPort) -> PID $($c.OwningProcess) ($($p.ProcessName))"
        Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
        Write-Host "  killed"
    } catch {
        Write-Host "  could not kill: $_"
    }
}
Write-Host "---"
Write-Host "After cleanup:"
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ports -contains $_.LocalPort } | Select-Object LocalPort,OwningProcess | Format-Table -AutoSize
