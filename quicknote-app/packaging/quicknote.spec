# PyInstaller 設定，由 packaging/build.bat 呼叫。兩種產出，對方都不需要安裝 Python：
#   預設          dist/QuickNote/ 資料夾（裡面有 QuickNote.exe）。啟動快，也較不會被防毒攔。要把整個資料夾交給同事。
#   build.bat onefile  dist/QuickNote.exe 單一檔案。只要給一個檔案，但每次啟動要先解開到暫存資料夾，會慢幾秒。
# 注意：這份設定在 Linux 上試打包過（可啟動），尚未在 Windows 上實際執行過。
import os

ROOT = os.path.abspath(os.path.join(SPECPATH, ".."))
ONEFILE = os.environ.get("QUICKNOTE_ONEFILE") == "1"


def tree(relative):
    """把一個資料夾整個收進安裝包，保留相對路徑。"""
    collected = []
    for folder, _, files in os.walk(os.path.join(ROOT, relative)):
        for name in files:
            collected.append((os.path.join(folder, name), os.path.relpath(folder, ROOT)))
    return collected


def exe_icon():
    """QuickNote.exe 的圖示：從 ui/assets/logo.png 轉成 .ico。轉不了就用預設圖示。"""
    try:
        from PIL import Image

        target = os.path.join(ROOT, "build", "quicknote.ico")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (256, 256)]
        Image.open(os.path.join(ROOT, "ui", "assets", "logo.png")).convert("RGBA").save(target, format="ICO", sizes=sizes)
        return target
    except Exception as err:
        print("無法產生 exe 圖示，使用預設圖示：", err)
        return None


analysis = Analysis(
    [os.path.join(ROOT, "run_quicknote.pyw")],
    pathex=[ROOT],
    datas=tree("ui"),
    hiddenimports=["pystray._win32", "webview.platforms.winforms", "webview.platforms.edgechromium", "PIL"],
    excludes=["tkinter", "pytest"],
)
pyz = PYZ(analysis.pure)
OPTIONS = dict(
    name="QuickNote",
    console=False,  # 常駐系統匣的程式不需要主控台視窗
    icon=exe_icon(),
)
if ONEFILE:
    EXE(pyz, analysis.scripts, analysis.binaries, analysis.datas, [], **OPTIONS)
else:
    exe = EXE(pyz, analysis.scripts, [], exclude_binaries=True, **OPTIONS)
    COLLECT(exe, analysis.binaries, analysis.datas, name="QuickNote")
