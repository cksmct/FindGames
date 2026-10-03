' open-url-later.vbs —— 等几秒再打开一个 URL（默认 4 秒）。给 start-dashboard.cmd 的 --open 用。
'
' 为什么不用 powershell -WindowStyle Hidden：它是控制台程序，会**附着到调用者的控制台**，
'   而 -WindowStyle Hidden 有可能把那个共享窗口一起隐藏掉（= 把服务器窗口藏了）。
'   wscript.exe 是 GUI 宿主、没有控制台，WScript.Sleep + sh.Run(url) 不碰调用者窗口。
'
' 用法: wscript.exe open-url-later.vbs "http://127.0.0.1:8787/" [毫秒]
Option Explicit
Dim ms
If WScript.Arguments.Count < 1 Then
  WScript.Echo "用法: wscript.exe open-url-later.vbs <url> [毫秒，默认 4000]"
  WScript.Quit 2
End If
ms = 4000
If WScript.Arguments.Count > 1 Then ms = CLng(WScript.Arguments(1))
WScript.Sleep ms
' 1 = 正常窗口（让浏览器自己决定是新标签还是新窗口）；False = 不等待
CreateObject("WScript.Shell").Run WScript.Arguments(0), 1, False
