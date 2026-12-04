param(
    [Parameter(Mandatory)][int]$BrowserPid,
    [Parameter(Mandatory)][string]$Profile,
    [ValidateScript({$_ -eq 0 -or ($_ -ge 9340 -and $_ -le 9347) -or ($_ -ge 9410 -and $_ -lt 9500)})][int]$Port=0,
    [Parameter(Mandatory)][string]$Binary
)
$ErrorActionPreference = 'Stop'
$Profile=[IO.Path]::GetFullPath($Profile)
$Binary=[IO.Path]::GetFullPath($Binary)
if ($Port -eq 0 -and [IO.Path]::GetFileName([IO.Path]::GetFullPath($Profile).TrimEnd('\','/')) -notmatch '^chrome-profile-l1-x(?:-[a-f0-9]{24})?$') {throw 'L1_WINDOW_ACCOUNT_PROFILE_MISMATCH'}
if ($Port -ge 9410 -and [IO.Path]::GetFileName([IO.Path]::GetFullPath($Profile).TrimEnd('\','/')) -notmatch '^chrome-profile-l1-x-[a-f0-9]{24}$') {
    throw 'L1_WINDOW_ACCOUNT_PROFILE_MISMATCH'
}
$owner = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $BrowserPid)
if (!$owner -or $owner.ExecutablePath -ne $Binary -or
    !$owner.CommandLine.Contains('--user-data-dir=' + $Profile) -or
    ($Port -ne 0 -and $owner.CommandLine -notmatch ('--remote-debugging-port=' + $Port + '(?:"|\s|$)')) -or
    ($Port -eq 0 -and $owner.CommandLine -match '--(?:remote-debugging-(?:port|pipe)|enable-automation)(?:=|\s|"|$)')) {
    throw 'L1_WINDOW_OWNER_MISMATCH'
}
Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;
public class L1LoginWindow {
    public delegate bool Callback(IntPtr h, IntPtr x);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr x);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int length);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr h, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    public static bool Show(uint pid) {
        bool found = false;
        EnumWindows((h,x) => {
            uint owner;GetWindowThreadProcessId(h,out owner);
            if(owner != pid) return true;
            var name=new StringBuilder(128);GetClassName(h,name,name.Capacity);
            if(name.ToString() != "Chrome_WidgetWin_1")return true;
            ShowWindowAsync(h,9);SetForegroundWindow(h);found=true;return false;
        },IntPtr.Zero);
        return found;
    }
}
'@
if (![L1LoginWindow]::Show([uint32]$BrowserPid)) { throw 'L1_WINDOW_NOT_FOUND' }
