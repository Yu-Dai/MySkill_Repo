<#
  Records the primary screen with ffmpeg and logs mouse clicks for "demo.js post".
  Started by:  node scripts/demo.js record --out=demo-raw.mp4   (or by record.cmd)

  -Target screen : records the monitor the mouse pointer is on when the countdown ends.
  -Target window : records the area of the window that is in front at that moment.

  Keys:  F9 (or the key given with -MarkKey) = mark a new scene,  Ctrl+Alt+F10 = stop.
  Only the state of the left mouse button, Ctrl, Alt, F10 and the mark key is polled.
  The keys are only watched, not intercepted: the application in front receives them too.
  No keyboard hook is installed and nothing that is typed is recorded.

  Every stage is written to the -Status file (pid=, state=...), so the caller can
  tell whether recording really started and, if not, why.

  This file must stay pure ASCII: Windows PowerShell 5.1 reads a script without
  a BOM in the system code page, which breaks any non-ASCII text in it.
#>
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$Fps = 30,
  [string]$Ffmpeg = "ffmpeg",
  [string]$Encoder = "libopenh264",
  [int]$Countdown = 5,
  [string]$MarkKey = "F9",
  [string]$Status = "",
  [ValidateSet("screen", "window")][string]$Target = "screen",
  [switch]$Pause,
  [switch]$Notify
)

$ErrorActionPreference = "Stop"

function Report([string]$line) {
  if ($Status -ne "") { try { Add-Content -LiteralPath $Status -Value $line -Encoding UTF8 } catch { } }
}
# On-screen feedback for the case where this script runs without a visible window.
# Everything here is optional: if Windows Forms is unavailable, recording still works.
# No [System.Windows.Forms...] or [System.Drawing...] type literals are used, so the
# script still compiles where those assemblies cannot be loaded.
$forms = $false
try { Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $forms = $true } catch { }
function Text([int[]]$codes) { return -join ($codes | ForEach-Object { [char]$_ }) }
function Show-Message([string]$text) {
  if (-not ($Notify -and $forms)) { return }
  try {
    $owner = New-Object System.Windows.Forms.Form
    $owner.TopMost = $true
    $box = "System.Windows.Forms.MessageBox" -as [type]
    $box::Show($owner, $text, "demo-video") | Out-Null
    $owner.Dispose()
  } catch { }
}
function Finish([int]$code) {
  if ($Pause) { Read-Host "Press Enter to close this window" | Out-Null }
  exit $code
}

Report "pid=$PID"
Report "state=starting"
Report "language=$($ExecutionContext.SessionState.LanguageMode)"

$console = [IntPtr]::Zero
$log = $null
$process = $null
try {
  $inv = [System.Globalization.CultureInfo]::InvariantCulture

  Add-Type -Namespace DemoVideo -Name Native -MemberDefinition @"
[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
[StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int Size; public RECT Monitor; public RECT Work; public int Flags; }
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int value);
[DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT point, int flags);
[DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
[DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT rect, int size);
[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
[DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
// First key that is held down, ignoring mouse buttons and modifier keys. 0 when none.
public static int PressedKey() {
  for (int k = 8; k <= 0xDE; k++) {
    if (k == 0x10 || k == 0x11 || k == 0x12 || k == 0x5B || k == 0x5C || (k >= 0xA0 && k <= 0xA5)) continue;
    if ((GetAsyncKeyState(k) & 0x8000) != 0) return k;
  }
  return 0;
}
[DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
"@

  # Work in real pixels on every monitor, so that the area given to ffmpeg and the
  # logged click positions use the same coordinates.
  try { [DemoVideo.Native]::SetProcessDpiAwareness(2) | Out-Null } catch { [DemoVideo.Native]::SetProcessDPIAware() | Out-Null }

  $VK_LBUTTON = 0x01; $VK_CONTROL = 0x11; $VK_MENU = 0x12; $VK_F10 = 0x79
  # F1..F12 are 0x70..0x7B. Anything else falls back to F9.
  $VK_MARK = 0x78
  if ($MarkKey -match "^[Ff](\d{1,2})$") { $n = [int]$Matches[1]; if ($n -ge 1 -and $n -le 12 -and $n -ne 10) { $VK_MARK = 0x6F + $n } else { $MarkKey = "F9" } } else { $MarkKey = "F9" }
  $MarkKey = $MarkKey.ToUpper()
  function Test-Key([int]$key) { return ([DemoVideo.Native]::GetAsyncKeyState($key) -band 0x8000) -ne 0 }

  $outPath = [System.IO.Path]::GetFullPath($Out)
  $outDir = [System.IO.Path]::GetDirectoryName($outPath)
  if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }
  $baseName = [System.IO.Path]::GetFileNameWithoutExtension($outPath)
  $logPath = [System.IO.Path]::Combine($outDir, $baseName + ".events.jsonl")
  $ffLog = "demo-video-ffmpeg.log"
  $ffLogPath = [System.IO.Path]::Combine($outDir, $ffLog)
  if (Test-Path -LiteralPath $ffLogPath) { Remove-Item -LiteralPath $ffLogPath -Force }

  Write-Host ""
  Write-Host "  demo-video screen recorder"
  Write-Host "  --------------------------"
  Write-Host "  $MarkKey            mark a new scene"
  Write-Host "  Ctrl+Alt+F10  stop recording"
  Write-Host ""
  Report "state=countdown"
  $banner = $null; $digit = $null
  if ($forms -and $Countdown -gt 0) {
    try {
      $banner = New-Object System.Windows.Forms.Form
      $banner.FormBorderStyle = "None"; $banner.StartPosition = "CenterScreen"; $banner.TopMost = $true; $banner.ShowInTaskbar = $false
      $banner.Width = 560; $banner.Height = 360; $banner.BackColor = "MidnightBlue"; $banner.Opacity = 0.9
      $digit = New-Object System.Windows.Forms.Label
      $digit.Dock = "Fill"; $digit.TextAlign = "MiddleCenter"; $digit.ForeColor = "White"
      $digit.Font = New-Object System.Drawing.Font("Segoe UI", 110)
      $banner.Controls.Add($digit)
      # "<key> next scene     Ctrl+Alt+F10 stop" under the digit, so the keys are in view when recording starts.
      try {
        $hint = New-Object System.Windows.Forms.Label
        $hint.Dock = "Bottom"; $hint.Height = 70; $hint.TextAlign = "MiddleCenter"; $hint.ForeColor = "White"
        $hint.Font = New-Object System.Drawing.Font("Microsoft JhengHei UI", 16)
        $hint.Text = $MarkKey + " " + (Text 0x63DB,0x5834) + "      Ctrl+Alt+F10 " + (Text 0x7D50,0x675F)
        $banner.Controls.Add($hint)
      } catch { }
      $banner.Show()
    } catch { $banner = $null }
  }
  for ($i = $Countdown; $i -gt 0; $i--) {
    Write-Host "  Recording starts in $i ..."
    if ($null -ne $banner) { try { $digit.Text = "$i"; $banner.Refresh() } catch { } }
    try { [Console]::Beep(700, 120) } catch { }
    Start-Sleep -Milliseconds 880
  }
  if ($null -ne $banner) { try { $banner.Close(); $banner.Dispose() } catch { } }

  # Keep this window out of the recording (no effect in some terminals; harmless).
  # With -Notify the console is hidden on purpose, so leave it alone.
  if (-not $Notify) { $console = [DemoVideo.Native]::GetConsoleWindow() }
  if ($console -ne [IntPtr]::Zero) { [DemoVideo.Native]::ShowWindow($console, 6) | Out-Null }
  Start-Sleep -Milliseconds 400

  # Decide what to record now, after the countdown: the user has had time to put the
  # pointer on the right monitor / bring the right window to the front.
  $at = New-Object DemoVideo.Native+POINT
  [DemoVideo.Native]::GetCursorPos([ref]$at) | Out-Null
  $monitor = New-Object DemoVideo.Native+MONITORINFO
  $monitor.Size = [System.Runtime.InteropServices.Marshal]::SizeOf($monitor)
  [DemoVideo.Native]::GetMonitorInfo([DemoVideo.Native]::MonitorFromPoint($at, 2), [ref]$monitor) | Out-Null
  $area = $monitor.Monitor
  $recorded = "screen"
  $follow = [IntPtr]::Zero
  if ($Target -eq "window") {
    $window = [DemoVideo.Native]::GetForegroundWindow()
    $rect = New-Object DemoVideo.Native+RECT
    $got = $false
    if ($window -ne [IntPtr]::Zero) {
      # The DWM bounds leave out the invisible resize border that GetWindowRect includes.
      try { $got = ([DemoVideo.Native]::DwmGetWindowAttribute($window, 9, [ref]$rect, 16) -eq 0) } catch { $got = $false }
      if (-not $got) { $got = [DemoVideo.Native]::GetWindowRect($window, [ref]$rect) }
    }
    # Keep the window area inside its own monitor (which may not be the one the pointer
    # is on); fall back to the whole monitor if the window is tiny.
    if ($got) {
      $at.X = [int](($rect.Left + $rect.Right) / 2); $at.Y = [int](($rect.Top + $rect.Bottom) / 2)
      [DemoVideo.Native]::GetMonitorInfo([DemoVideo.Native]::MonitorFromPoint($at, 2), [ref]$monitor) | Out-Null
      $area = $monitor.Monitor
      $rect.Left = [Math]::Max($rect.Left, $area.Left); $rect.Top = [Math]::Max($rect.Top, $area.Top)
      $rect.Right = [Math]::Min($rect.Right, $area.Right); $rect.Bottom = [Math]::Min($rect.Bottom, $area.Bottom)
      # Record the whole monitor the window is on and log where the window is over time;
      # editing crops each moment to the window, so it can be moved or resized while recording.
      if (($rect.Right - $rect.Left) -ge 320 -and ($rect.Bottom - $rect.Top) -ge 240) { $recorded = "window"; $follow = $window }
    }
  }
  $left = $area.Left; $top = $area.Top
  # yuv420p needs even width and height.
  $width = ($area.Right - $area.Left); $width -= ($width % 2)
  $height = ($area.Bottom - $area.Top); $height -= ($height % 2)
  Report "area=$recorded ${width}x${height} at $left,$top"

  $Codec = "-c:v libopenh264 -b:v 16M -g 60 -allow_skip_frames 0"
  if ($Encoder -eq "libx264") { $Codec = "-c:v libx264 -preset ultrafast -crf 16" }
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $Ffmpeg
  $info.Arguments = "-y -loglevel error -f gdigrab -framerate $Fps -draw_mouse 1 -offset_x $left -offset_y $top -video_size ${width}x${height} -i desktop $Codec -pix_fmt yuv420p `"$outPath`""
  $info.UseShellExecute = $false
  $info.RedirectStandardInput = $true
  # ffmpeg writes its own messages to demo-video-ffmpeg.log next to the video.
  $info.WorkingDirectory = $outDir
  $info.EnvironmentVariables["FFREPORT"] = "file=${ffLog}:level=24"

  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $process = [System.Diagnostics.Process]::Start($info)

  # Give ffmpeg a moment: if it cannot capture or encode it exits right away.
  Start-Sleep -Milliseconds 1200
  if ($process.HasExited) { throw "ffmpeg exited right after starting (exit code $($process.ExitCode)). See $ffLogPath" }

  $log = New-Object System.IO.StreamWriter($logPath, $false, (New-Object System.Text.UTF8Encoding($false)))
  $log.AutoFlush = $true
  $log.WriteLine("{`"type`":`"meta`",`"tool`":`"record-screen`",`"pid`":$PID,`"target`":`"$recorded`",`"markKey`":`"$MarkKey`",`"region`":{`"x`":$left,`"y`":$top,`"width`":$width,`"height`":$height}}")
  Report "state=recording"
  try { [Console]::Beep(1000, 200) } catch { }

  function Now() { return $clock.Elapsed.TotalSeconds.ToString("0.000", $inv) }

  $wasDown = $false; $wasMark = $false; $marks = 0
  $cur = New-Object DemoVideo.Native+RECT
  $winL = -1; $winT = -1; $winR = -1; $winB = -1; $nextWin = 0.0
  # Keyboard and pointer are logged so that editing can follow what the user did:
  # a plain key press is logged as a time only (never which key, so typed text is not stored);
  # a shortcut (with Ctrl, Alt or Win) is logged with its name. The pointer position is
  # logged a few times a second while it moves.
  $wasKey = 0; $lastX = -99999; $lastY = -99999; $nextMove = 0.0
  function Key-Name([int]$k) {
    if (($k -ge 0x30 -and $k -le 0x39) -or ($k -ge 0x41 -and $k -le 0x5A)) { return [string][char]$k }
    if ($k -ge 0x70 -and $k -le 0x7B) { return "F" + ($k - 0x6F) }
    switch ($k) { 0x0D { return "Enter" } 0x1B { return "Esc" } 0x20 { return "Space" } 0x09 { return "Tab" } 0x2E { return "Del" } 0x25 { return "Left" } 0x26 { return "Up" } 0x27 { return "Right" } 0x28 { return "Down" } }
    return "Key"
  }
  $point = New-Object DemoVideo.Native+POINT
  $stopAt = $null
  try {
    while (-not $process.HasExited) {
      $down = Test-Key $VK_LBUTTON
      if ($down -and -not $wasDown) {
        [DemoVideo.Native]::GetCursorPos([ref]$point) | Out-Null
        $log.WriteLine("{`"type`":`"down`",`"t`":$(Now),`"x`":$($point.X),`"y`":$($point.Y)}")
      }
      if ($wasDown -and -not $down) {
        # Button released: lets editing tell a drag from a click.
        [DemoVideo.Native]::GetCursorPos([ref]$point) | Out-Null
        $log.WriteLine("{`"type`":`"up`",`"t`":$(Now),`"x`":$($point.X),`"y`":$($point.Y)}")
      }
      $wasDown = $down
      $hot = (Test-Key $VK_CONTROL) -and (Test-Key $VK_MENU)
      $mark = Test-Key $VK_MARK
      $key = [DemoVideo.Native]::PressedKey()
      if ($key -ne 0 -and $key -ne $wasKey -and $key -ne $VK_MARK -and -not ($hot -and $key -eq $VK_F10)) {
        $mods = @()
        if (Test-Key $VK_CONTROL) { $mods += "Ctrl" }
        if (Test-Key $VK_MENU) { $mods += "Alt" }
        if ((Test-Key 0x5B) -or (Test-Key 0x5C)) { $mods += "Win" }
        if ($mods.Count -gt 0) { $log.WriteLine("{`"type`":`"key`",`"t`":$(Now),`"combo`":`"$(($mods + (Key-Name $key)) -join '+')`"}") }
        else { $log.WriteLine("{`"type`":`"key`",`"t`":$(Now)}") }
      }
      $wasKey = $key
      $elapsed = $clock.Elapsed.TotalSeconds
      if ($follow -ne [IntPtr]::Zero -and $elapsed -ge $nextWin) {
        $nextWin = $elapsed + 0.15
        $ok = $false
        try { $ok = ([DemoVideo.Native]::DwmGetWindowAttribute($follow, 9, [ref]$cur, 16) -eq 0) } catch { $ok = $false }
        if (-not $ok) { $ok = [DemoVideo.Native]::GetWindowRect($follow, [ref]$cur) }
        if ($ok -and ($cur.Left -ne $winL -or $cur.Top -ne $winT -or $cur.Right -ne $winR -or $cur.Bottom -ne $winB)) {
          $winL = $cur.Left; $winT = $cur.Top; $winR = $cur.Right; $winB = $cur.Bottom
          $log.WriteLine("{`"type`":`"win`",`"t`":$(Now),`"x`":$winL,`"y`":$winT,`"w`":$($winR - $winL),`"h`":$($winB - $winT)}")
        }
      }
      if ($elapsed -ge $nextMove) {
        $nextMove = $elapsed + 0.06
        [DemoVideo.Native]::GetCursorPos([ref]$point) | Out-Null
        if ([Math]::Abs($point.X - $lastX) + [Math]::Abs($point.Y - $lastY) -ge 4) {
          $lastX = $point.X; $lastY = $point.Y
          $log.WriteLine("{`"type`":`"move`",`"t`":$(Now),`"x`":$lastX,`"y`":$lastY}")
        }
      }
      if ($mark -and -not $wasMark) { $log.WriteLine("{`"type`":`"mark`",`"t`":$(Now)}"); $marks++; try { [Console]::Beep(880, 120) } catch { } }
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
    $log.Close(); $log = $null
  }

  if ($null -eq $stopAt) { throw "ffmpeg stopped by itself while recording (exit code $($process.ExitCode)). See $ffLogPath" }
  if (-not (Test-Path -LiteralPath $outPath) -or ((Get-Item -LiteralPath $outPath).Length -lt 10000)) { throw "recording stopped but no usable video was written. See $ffLogPath" }

  if ($console -ne [IntPtr]::Zero) { [DemoVideo.Native]::ShowWindow($console, 9) | Out-Null }
  try { [Console]::Beep(660, 150) } catch { }
  Report "state=done"
  Write-Host ""
  Write-Host "Done. $marks scene mark(s)."
  Write-Host "Video : $outPath"
  Write-Host "Clicks: $logPath"
  Write-Host "Next  : tell the assistant the recording is finished."
  # "Recording finished. Go back to the AI assistant and say it is done."
  Show-Message ((Text 0x9304,0x5F71,0x5B8C,0x6210,0x3002,0x8ACB,0x56DE,0x5230,0x20,0x41,0x49,0x20,0x52A9,0x7406,0x8AAA,0x300C,0x9304,0x597D,0x4E86,0x300D,0x3002) + "`n`n" + $outPath)
  Finish 0
}
catch {
  if ($null -ne $log) { try { $log.Close() } catch { } }
  if ($null -ne $process) { try { if (-not $process.HasExited) { $process.Kill() } } catch { } }
  $message = "$($_.Exception.Message)" -replace "[\r\n]+", " "
  Report "state=error"
  Report "error=$message"
  Report "at=line $($_.InvocationInfo.ScriptLineNumber)"
  try { if ($console -ne [IntPtr]::Zero) { [DemoVideo.Native]::ShowWindow($console, 9) | Out-Null } } catch { }
  Write-Host ""
  Write-Host "ERROR: $message"
  # "Recording failed"
  Show-Message ((Text 0x9304,0x5F71,0x5931,0x6557) + "`n`n" + $message)
  Finish 2
}
