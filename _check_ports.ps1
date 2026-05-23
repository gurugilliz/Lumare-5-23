Write-Host "=== Dev processes ==="
Get-Process node,python,electron -ErrorAction SilentlyContinue | Select-Object ProcessName,Id,StartTime | Format-Table -AutoSize

Write-Host "=== Listening on dev ports ==="
$ports = 3000,3001,3002,3003,3004,3005,8000
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ports -contains $_.LocalPort } | Select-Object LocalPort,OwningProcess | Format-Table -AutoSize
