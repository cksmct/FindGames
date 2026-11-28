' run-hidden.vbs —— 用 wscript 启动一个**完全没有窗口**的子进程（计划任务专用）。
'
' 为什么需要它：任务计划用 node.exe（控制台程序）当动作时，实测进程虽然 MainWindowHandle=0，
'   但任务启动瞬间仍可能闪一下控制台；而 wscript.exe 是 GUI 子系统程序，**从不创建控制台**，
'   再用 sh.Run(cmd, 0, ...)（0 = 隐藏窗口）启动子进程 → 全程零窗口、零任务栏图标。
'
' 用法（任务计划的「操作」里这样填）：
'   wscript.exe "D:\Source\projects\new-term-radar\tools\run-hidden.vbs" ^
'     "D:\Program Files\nodejs\node.exe" collect src\collect.mjs
'
' 参数：<node.exe 路径> <run-logged.mjs 的日志名> <要跑的脚本> [脚本参数...]
' 日志仍然写在 logs\<日志名>.log（由 src/run-logged.mjs 负责）。
Option Explicit
Dim sh, fso, repo, nodeExe, cmd, i
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

' 本文件在 <仓库>\tools\ 下 → 仓库根 = 上上级目录
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))

If WScript.Arguments.Count < 3 Then
  WScript.Echo "用法: wscript.exe run-hidden.vbs <node.exe> <日志名> <脚本> [参数...]"
  WScript.Quit 2
End If

nodeExe = WScript.Arguments(0)
cmd = """" & nodeExe & """ """ & repo & "\src\run-logged.mjs"""
For i = 1 To WScript.Arguments.Count - 1
  cmd = cmd & " " & WScript.Arguments(i)
Next

sh.CurrentDirectory = repo
' 0 = 隐藏窗口 · False = 不等待（任务立刻结束，子进程继续在后台跑）
sh.Run cmd, 0, False
