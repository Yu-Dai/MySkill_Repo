"""QuickNote 的啟動檔。副檔名 .pyw 會用 pythonw 執行，不會跳出黑色的命令視窗。

start.bat 與「開機自動啟動」都執行這個檔案。開發時也可以用 python -m quicknote。
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from quicknote.__main__ import main  # noqa: E402 - 要先把這個資料夾加進搜尋路徑

if __name__ == "__main__":
    raise SystemExit(main())
