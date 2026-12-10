<#
  錄下整個主螢幕，同時記下滑鼠點擊的時間與位置，給 demo.js post 使用。
      powershell -ExecutionPolicy Bypass -File record-screen.ps1 -Out demo-raw.mp4
  F9 標記換場，F10 結束。需要 ffmpeg（放在 PATH，或用 -Ffmpeg 指定路徑）。

  只查詢滑鼠左鍵、F9、F10 這三個按鍵的狀態，不安裝鍵盤掛鉤，也不記錄任何打字內容。
  注意：這支腳本尚未在 Windows 上實際執行過。
#>
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$Fps = 30,
  [string]$Ffmpeg = "ffmpeg"
)

$ErrorActionPreference = "Stop"

Add-Type -Namespace DemoVideo -Name Native -MemberDefinition @"
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
[DllImport("user32.dll")] public static extern bool GetCursorPos(out System.Drawing.Point point);
"@ -ReferencedAssemblies System.Drawing

Add-Type -AssemblyName System.Windows.Forms
# 讓滑鼠座標和錄到的畫面用同一種像素（螢幕縮放不是 100% 時才會一致）
[DemoVideo.Native]::SetProcessDPIAware() | Out-Null
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds

$VK_LBUTTON = 0x01; $VK_F9 = 0x78; $VK_F10 = 0x79
$POLL_MS = 15

$outPath = [System.IO.Path]::GetFullPath($Out)
$logPath = [System.IO.Path]::ChangeExtension($outPath, $null).TrimEnd('.') + ".events.jsonl"

$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $Ffmpeg
$info.Arguments = "-y -loglevel error -f gdigrab -framerate $Fps -draw_mouse 1 -i desktop -c:v libx264 -preset ultrafast -crf 16 -pix_fmt yuv420p `"$outPath`""
$info.UseShellExecute = $false
$info.RedirectStandardInput = $true
$process = [System.Diagnostics.Process]::Start($info)

# ffmpeg 啟動到真正開始錄要一點時間；這段時間差之後可以用 post 的 --offset 微調
Start-Sleep -Milliseconds 600
$clock = [System.Diagnostics.Stopwatch]::StartNew()

$log = New-Object System.IO.StreamWriter($logPath, $false, (New-Object System.Text.UTF8Encoding($false)))
$log.WriteLine("{`"type`":`"meta`",`"width`":$($screen.Width),`"height`":$($screen.Height),`"offset`":0.6}")

Write-Host "錄影中：$outPath"
Write-Host "F9 標記換場，F10 結束。"

$wasDown = $false; $wasMark = $false
$point = New-Object System.Drawing.Point
try {
  while (-not $process.HasExited) {
    $t = [math]::Round($clock.Elapsed.TotalSeconds, 3)
    $down = ([DemoVideo.Native]::GetAsyncKeyState($VK_LBUTTON) -band 0x8000) -ne 0
    if ($down -and -not $wasDown) {
      [DemoVideo.Native]::GetCursorPos([ref]$point) | Out-Null
      $log.WriteLine("{`"type`":`"down`",`"t`":$t,`"x`":$($point.X),`"y`":$($point.Y)}")
    }
    $wasDown = $down
    $mark = ([DemoVideo.Native]::GetAsyncKeyState($VK_F9) -band 0x8000) -ne 0
    if ($mark -and -not $wasMark) { $log.WriteLine("{`"type`":`"mark`",`"t`":$t}"); Write-Host "已標記 $t 秒" }
    $wasMark = $mark
    if (([DemoVideo.Native]::GetAsyncKeyState($VK_F10) -band 0x8000) -ne 0) { break }
    Start-Sleep -Milliseconds $POLL_MS
  }
}
finally {
  $log.Close()
  if (-not $process.HasExited) { $process.StandardInput.Write("q"); $process.WaitForExit(8000) | Out-Null }
}

Write-Host "完成。影片：$outPath"
Write-Host "滑鼠紀錄：$logPath"
Write-Host "下一步：node scripts/demo.js post --video=`"$outPath`" --events=`"$logPath`" --out=draft.json"
