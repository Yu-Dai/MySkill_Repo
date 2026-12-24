# 隨附的第三方元件

放在這裡是為了讓這個 skill 不用另外安裝東西就能用。兩者都沒有修改過。

| 元件 | 版本 | 授權 | 來源 |
| --- | --- | --- | --- |
| `ffmpeg/ffmpeg.exe.gz` | FFmpeg n8.1（Windows 64 位元，LGPL 版，2026-12-14 的建置） | LGPL v3，全文在 `ffmpeg/LICENSE.txt` | 執行檔：https://github.com/BtbN/FFmpeg-Builds/releases （`ffmpeg-n8.1-latest-win64-lgpl-8.1.zip`）；原始碼：https://ffmpeg.org/ 與 https://github.com/BtbN/FFmpeg-Builds |
| `playwright-core/` | 1.66.0（拿掉了型別定義） | Apache 2.0，全文在 `playwright-core/LICENSE` | https://www.npmjs.com/package/playwright-core |

- ffmpeg 選的是 LGPL 版，不含 GPL 的元件（例如 x264）；H.264 編碼用的是 OpenH264（BSD 授權）。這個 skill 只把它當成獨立的程式呼叫，沒有連結它的程式碼。
- `ffmpeg.exe.gz` 第一次使用時會自動解壓縮成旁邊的 `ffmpeg.exe`（約 134 MB，不會進版本控制）。
- 想換成自己的 ffmpeg：設定環境變數 `FFMPEG` 指向它。
