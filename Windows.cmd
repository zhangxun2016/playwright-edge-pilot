@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 20 or later with npm, then reopen Windows.cmd.
  goto failed
)
node.exe setup.cjs --test
if errorlevel 1 goto failed
echo 请在 Edge 加载上面的 extension 文件夹，打开 Pilot 管理页并复制 Token。
choice /m "现在配对吗？按 Y 继续，按 N 稍后配对"
if errorlevel 2 goto done
node.exe pair.cjs
if errorlevel 1 goto failed
:done
popd
pause
exit /b 0
:failed
popd
pause
exit /b 1
