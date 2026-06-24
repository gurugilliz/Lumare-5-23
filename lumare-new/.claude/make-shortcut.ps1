$projectPath = Split-Path -Parent $PSScriptRoot
$desktop = [Environment]::GetFolderPath('Desktop')

# Shortcut 1: Launch the app
$shortcut = Join-Path $desktop 'Lumare.lnk'
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($shortcut)
$sc.TargetPath = "$projectPath\start-lumare.bat"
$sc.WorkingDirectory = $projectPath
$sc.WindowStyle = 1
$sc.Description = 'Launch Lumare backend, frontend, and open the app'
$sc.IconLocation = 'C:\Windows\System32\shell32.dll,137'
$sc.Save()
Write-Host "Created: $shortcut"

# Shortcut 2: Open Claude Code in the project
$shortcut2 = Join-Path $desktop 'Lumare Claude.lnk'
$sc2 = $ws.CreateShortcut($shortcut2)
$sc2.TargetPath = 'cmd.exe'
$sc2.Arguments = "/K `"cd /d `"$projectPath`" && claude`""
$sc2.WorkingDirectory = $projectPath
$sc2.WindowStyle = 1
$sc2.Description = 'Open Claude Code in Lumare project'
$sc2.IconLocation = 'C:\Windows\System32\shell32.dll,137'
$sc2.Save()
Write-Host "Created: $shortcut2"

Write-Host ""
Write-Host "Done! Two shortcuts on your Desktop:"
Write-Host "  'Lumare'        - launches the app"
Write-Host "  'Lumare Claude' - opens Claude Code (talk to Claude directly)"
