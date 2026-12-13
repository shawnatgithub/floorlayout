@echo off
chcp 65001 >nul
rem 一键构建：数据流水线 + 前端打包（开发文档 附录 B）
cd /d %~dp0\..
echo ===[1/2] 数据构建 tools\build_floors.py ===
python tools\build_floors.py || exit /b 1
echo ===[2/2] 前端构建 viewer-src ===
cd viewer-src
call npm run build || exit /b 1
echo === 完成：双击 dist\index.html 打开 ===
