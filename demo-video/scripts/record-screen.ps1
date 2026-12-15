<#
  Records the primary screen with ffmpeg and logs mouse clicks for "demo.js post".
  Normally started by:  node scripts/demo.js record --out=demo-raw.mp4

  Keys:  Ctrl+Alt+F9 = mark a new scene,  Ctrl+Alt+F10 = stop.
  Only the state of the left mouse button, Ctrl, Alt, F9 and F10 is polled.
  No keyboard hook is installed and nothing that is typed is recorded.

  This file must stay pure ASCII: Windows PowerShell 5.1 reads a script without
  a BOM in the system code page, which breaks any non-ASCII text in it.
#>
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$Fps = 30,
  [string]$Ffmpeg = "ffmpeg",
  [string]$Encoder = "libopenh264",
  [int]$Countdown = 3,
  [switch]$Pause
)

$ErrorActionPreference = "Stop"
$inv = [System.Globalization.CultureInfo]::InvariantCulture

function Finish([int]$code) {
  if ($Pause) { Read-Host "Press Enter to close this window" | Out-Null }
  exit $code
}

Add-Type -Namespace DemoVideo -Name Native -MemberDefinition @"
[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
[DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
[DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
"@

# Cursor positions and the screen size are read in the same coordinate space,
# and "post" rescales them to the video size, so display scaling does not matter.
[DemoVideo.Native]::SetProcessDPIAware() | Out-Null
$width = [DemoVideo.Native]::GetSystemMetrics(0)
$height = [DemoVideo.Native]::GetSystemMetrics(1)

$VK_LBUTTON = 0x01; $VK_CONTROL = 0x11; $VK_MENU = 0x12; $VK_F9 = 0x78; $VK_F10 = 0x79
function Test-Key([int]$key) { return ([DemoVideo.Native]::GetAsyncKeyState($key) -band 0x8000) -ne 0 }

$outPath = [System.IO.Path]::GetFullPath($Out)
$outDir = [System.IO.Path]::GetDirectoryName($outPath)
if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
$logPath = [System.IO.Path]::Combine($outDir, [System.IO.Path]::GetFileNameWithoutExtension($outPath) + ".events.jsonl")

Write-Host ""
Write-Host "  demo-video screen recorder"
Write-Host "  --------------------------"
Write-Host "  Ctrl+Alt+F9   mark a new scene"
Write-Host "  Ctrl+Alt+F10  stop recording"
Write-Host ""
for ($i = $Countdown; $i -gt 0; $i--) { Write-Host "  Recording starts in $i ..."; Start-Sleep -Seconds 1 }

# Keep this window out of the recording (no effect in some terminals; harmless).
$console = [DemoVideo.Native]::GetConsoleWindow()
if ($console -ne [IntPtr]::Zero) { [DemoVideo.Native]::ShowWindow($console, 6) | Out-Null }
Start-Sleep -Milliseconds 400

$Codec = "-c:v libopenh264 -b:v 16M -g 60 -allow_skip_frames 0"
if ($Encoder -eq "libx264") { $Codec = "-c:v libx264 -preset ultrafast -crf 16" }
$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $Ffmpeg
# The crop keeps width and height even, which yuv420p requires.
$info.Arguments = "-y -loglevel error -f gdigrab -framerate $Fps -draw_mouse 1 -i desktop -vf `"crop=trunc(iw/2)*2:trunc(ih/2)*2`" $Codec -pix_fmt yuv420p `"$outPath`""
$info.UseShellExecute = $false
$info.RedirectStandardInput = $true

$clock = [System.Diagnostics.Stopwatch]::StartNew()
try { $process = [System.Diagnostics.Process]::Start($info) }
catch {
  if ($console -ne [IntPtr]::Zero) { [DemoVideo.Native]::ShowWindow($console, 9) | Out-Null }
  Write-Host "ERROR: cannot start ffmpeg ($Ffmpeg): $($_.Exception.Message)"
  Finish 2
}

$log = New-Object System.IO.StreamWriter($logPath, $false, (New-Object System.Text.UTF8Encoding($false)))
$log.AutoFlush = $true
$log.WriteLine("{`"type`":`"meta`",`"tool`":`"record-screen`",`"width`":$width,`"height`":$height}")

function Now() { return $clock.Elapsed.TotalSeconds.ToString("0.000", $inv) }

$wasDown = $false; $wasMark = $false; $marks = 0
$point = New-Object DemoVideo.Native+POINT
$stopAt = $null
try {
  while (-not $process.HasExited) {
    $down = Test-Key $VK_LBUTTON
    if ($down -and -not $wasDown) {
      [DemoVideo.Native]::GetCursorPos([ref]$point) | Out-Null
      $log.WriteLine("{`"type`":`"down`",`"t`":$(Now),`"x`":$($point.X),`"y`":$($point.Y)}")
    }
    $wasDown = $down
    $hot = (Test-Key $VK_CONTROL) -and (Test-Key $VK_MENU)
    $mark = $hot -and (Test-Key $VK_F9)
    if ($mark -and -not $wasMark) { $log.WriteLine("{`"type`":`"mark`",`"t`":$(Now)}"); $marks++; [Console]::Beep(880, 80) }
    $wasMark = $mark
    if ($hot -and (Test-Key $VK_F10)) { $stopAt = Now; break }
    Start-Sleep -Milliseconds 15
  }
}
finally {
  if (-not $process.HasExited) {
    if ($null -eq $stopAt) { $stopAt = Now }
    try { $process.StandardInput.Write("q"); $process.StandardInput.Flush() } catch { }
    if (-not $process.WaitForExit(15000)) { $process.Kill() }
  }
  # "end" lets post line the click times up with the video: video time = t - (end - video length).
  if ($null -ne $stopAt) { $log.WriteLine("{`"type`":`"end`",`"t`":$stopAt}") }
  $log.Close()
  if ($console -ne [IntPtr]::Zero) { [DemoVideo.Native]::ShowWindow($console, 9) | Out-Null }
}

$ok = ($null -ne $stopAt) -and (Test-Path -LiteralPath $outPath) -and ((Get-Item -LiteralPath $outPath).Length -gt 10000)
Write-Host ""
if (-not $ok) {
  Write-Host "ERROR: ffmpeg stopped early (exit code $($process.ExitCode)) and no usable video was written."
  Write-Host "Check the ffmpeg message above. It needs a build with gdigrab and an H.264 encoder."
  Finish 3
}
[Console]::Beep(660, 150)
Write-Host "Done. $marks scene mark(s)."
Write-Host "Video : $outPath"
Write-Host "Clicks: $logPath"
Write-Host "Next  : tell the assistant the recording is finished."
Finish 0
