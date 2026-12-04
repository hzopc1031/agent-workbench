param([Parameter(Mandatory)][string]$Profile,[Parameter(Mandatory)][string]$Binary)
$ErrorActionPreference='Stop'
$Profile=[IO.Path]::GetFullPath($Profile)
$Binary=[IO.Path]::GetFullPath($Binary)
if([IO.Path]::GetFileName([IO.Path]::GetFullPath($Profile).TrimEnd('\','/')) -notmatch '^chrome-profile-l1-x(?:-[a-f0-9]{24})?$'){throw 'X_NATIVE_PROFILE_MISMATCH'}
$pattern='--user-data-dir=(?:"'+[regex]::Escape($Profile)+'"|'+[regex]::Escape($Profile)+')(?=\s|"|$)'
$rows=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object {$_.ExecutablePath -ieq $Binary -and $_.CommandLine -notmatch '--type(?:=|\s)' -and $_.CommandLine -match $pattern} | ForEach-Object {
 [pscustomobject]@{pid=$_.ProcessId;native=($_.CommandLine -notmatch '--(?:remote-debugging-(?:port|pipe)|enable-automation)(?:=|\s|"|$)')}
})
ConvertTo-Json -InputObject $rows -Compress
