param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference = 'Stop'
$data = Join-Path $Root 'user-data'
$state = Join-Path $data 'state'
$env:MAGNITUDE_DEV_DATA_DIR = $data
$env:MAGNITUDE_DESKTOP_STATE_DIR = $state
$addon = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\daemon-management\dist\native\win32-x64\desktop-host.node'))
& bun -e 'const native=require(process.argv[1]); for (const path of process.argv.slice(2)) native.preparePrivateDirectory(path)' $addon $data $state (Join-Path $data 'updates')
if ($LASTEXITCODE -ne 0) { throw 'Native fixture profile initialization failed' }
$defaultInstallation = Join-Path $env:LOCALAPPDATA 'Programs\Magnitude'
$installation = Join-Path $Root 'Missing parent\Custom Magnitude installation'
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MagnitudeDesktop'
if ((Test-Path $installation) -or (Test-Path $defaultInstallation)) { throw 'Installer fixture requires an unused installation path' }
if (Test-Path $registration) { throw 'Installer fixture requires an unused registration' }
function Invoke-Installer([string]$Path, [int]$Expected, [string]$Destination) {
  # NSIS parses /D= as the final argument, with a raw path even when it contains spaces.
  $arguments = if ($Destination) { "/S /D=$Destination" } else { '/S' }
  $process = Start-Process -FilePath $Path -ArgumentList $arguments -PassThru
  if (!$process.WaitForExit(60000)) {
    Stop-Process -Id $process.Id -Force
    throw 'Installer fixture timed out'
  }
  if ($process.ExitCode -ne $Expected) { throw "Installer returned $($process.ExitCode), expected $Expected" }
}
function Assert-Version([string]$Version) {
  $installed = Get-ItemProperty $registration
  if ($installed.DisplayVersion -ne $Version) { throw 'Registered version differs' }
  if ($installed.InstallLocation -ne $installation) { throw 'Custom installation directory was not preserved' }
  if (Test-Path $defaultInstallation) { throw 'Installer unexpectedly wrote to the default directory' }
  if ([IO.File]::ReadAllText((Join-Path $installation 'resources\fixture-version.txt')) -ne $Version) { throw 'Installed payload version differs' }
}
$environment = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$originalPath = $environment.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
$cliDirectory = Join-Path $env:LOCALAPPDATA 'Programs\Magnitude CLI'
function Assert-CliPath {
  $expected = if ([string]::IsNullOrEmpty($originalPath)) { $cliDirectory } else { "$cliDirectory;$originalPath" }
  if ($environment.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) -cne $expected) { throw 'Installer PATH registration differs' }
  if ((Get-ItemProperty $registration).OwnedCliPath -ne $cliDirectory) { throw 'Installer did not record CLI PATH ownership' }
  if (!(Test-Path -LiteralPath (Join-Path $cliDirectory 'magnitude.exe'))) { throw 'Installer did not publish CLI launcher' }
}
$old = Join-Path $Root '1.2.3\magnitude-desktop-windows-x64-1.2.3.exe'
$next = Join-Path $Root '1.2.4\magnitude-desktop-windows-x64-1.2.4.exe'
$conflict = Join-Path $Root 'old npm bin'
New-Item -ItemType Directory $conflict | Out-Null
[IO.File]::WriteAllText((Join-Path $conflict 'magnitude.cmd'), '@exit /b 0')
$launchPath = $env:PATH
try {
  $env:PATH = "$installation;$conflict;$launchPath"
  Invoke-Installer $old 0 $installation
  if (Test-Path (Join-Path $conflict 'magnitude.cmd')) { throw 'Installer left the old command on PATH' }
} finally { $env:PATH = $launchPath }
Invoke-Installer $old 0
Assert-CliPath
Assert-Version '1.2.3'
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'Magnitude.lnk'))
if ($shortcut.WorkingDirectory -ne $installation) { throw 'Application shortcut has an invalid working directory' }
$unknown = Join-Path $installation 'unrelated user file.txt'
[IO.File]::WriteAllText($unknown, 'preserve this file')
Invoke-Installer $next 13
Assert-Version '1.2.3'
if ([IO.File]::ReadAllText($unknown) -ne 'preserve this file') { throw 'Unexpected file was changed' }
Remove-Item -LiteralPath $unknown
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$startup = '"' + (Join-Path $installation 'Magnitude.exe') + '" --background'
New-Item -Path $run -Force | Out-Null
New-ItemProperty -Path $run -Name 'dev.magnitude.desktop' -Value $startup -PropertyType String -Force | Out-Null
Assert-Version '1.2.4'
Assert-CliPath
Invoke-Installer (Join-Path $installation 'Uninstall Magnitude.exe') 0
$deadline = (Get-Date).AddSeconds(30)
while ((Test-Path $installation) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
if ((Test-Path $installation) -or (Test-Path $registration)) { throw 'Uninstaller did not finish' }
if (Test-Path -LiteralPath $cliDirectory) { throw 'Uninstaller did not remove CLI launcher directory' }
if ((Get-ItemProperty $run -Name 'dev.magnitude.desktop' -ErrorAction SilentlyContinue)) { throw 'Uninstaller retained owned startup' }
$afterPath = $environment.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
if ([string]$afterPath -cne [string]$originalPath) { throw 'Uninstall changed unrelated PATH entries' }
$environment.Dispose()
Write-Output 'PASS actual NSIS fresh install, unknown-file refusal, upgrade, startup preservation and uninstall'
$global:LASTEXITCODE = 0
