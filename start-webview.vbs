' WebView2 launcher. Self-contained: it does not call another start script.
' The helper console starts minimized. 7 = SW_SHOWMINNOACTIVE.
' Splash (lhr\assets\splash.hta) is guarded by %TEMP%\lhr-splash.owner for 30 seconds
' so a second window does not flash a new splash. Python sees that marker and skips its own.
Option Explicit

Const SW_HIDE = 0
Const SW_SHOWMINNOACTIVE = 7

Dim fso, sh, env, dir, q, uvExe, rc, logPath, gpu
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
q = Chr(34)
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
logPath = dir & "\webview.log"
Set env = sh.Environment("PROCESS")
env("LHR_WEBVIEW_LOG") = logPath
gpu = sh.ExpandEnvironmentStrings("%LHR_WEBVIEW_GPU%")
If gpu = "%LHR_WEBVIEW_GPU%" Then gpu = ""

If Not AppInstalled() Then
  WriteLogHeader ""
  LogLine "App is not installed yet. Double-click install.cmd first."
  MsgBox "Local HTML Reader is not installed yet." & vbCrLf & _
    "The .venv folder or frontend\dist\index.html is missing." & vbCrLf & _
    "Double-click install.cmd first.", 16, "Local HTML Reader"
  WScript.Quit 1
End If

uvExe = FindUv()
WriteLogHeader uvExe
If uvExe = "" Then
  LogLine "uv.exe not found. Run install.cmd."
  MsgBox "uv.exe was not found." & vbCrLf & _
    "Double-click install.cmd first.", 16, "Local HTML Reader"
  WScript.Quit 1
End If

StartSplash
rc = RunMinimized(ServerCommand())
LogLine "start-webview.vbs: app exited with code " & rc
If rc <> 0 Then
  MsgBox "Local HTML Reader failed to start (code " & rc & ")." & vbCrLf & _
    "Double-click install.cmd, then try again.", 16, "Local HTML Reader"
End If
WScript.Quit rc

Function AppInstalled()
  AppInstalled = fso.FolderExists(dir & "\.venv") And fso.FileExists(dir & "\frontend\dist\index.html")
End Function

Function FindUv()
  ' One hidden cmd.exe /v:on /c. Delayed !UV_EXE! expands after find-uv.cmd sets it.
  ' A plain %UV_EXE% on that same line would expand before the call ran.
  Dim finder, outPath, inner, cmd, ts, line
  FindUv = ""
  line = ""
  finder = dir & "\scripts\find-uv.cmd"
  If Not fso.FileExists(finder) Then Exit Function
  outPath = TempDir() & "\lhr-find-uv-" & fso.GetTempName
  inner = "if not defined SystemRoot set " & q & "SystemRoot=C:\Windows" & q
  inner = inner & "& if not defined PATHEXT set " & q & "PATHEXT=.COM;.EXE;.BAT;.CMD" & q
  inner = inner & "& set " & q & "PATH=!SystemRoot!\System32;!SystemRoot!\System32\WindowsPowerShell\v1.0;!PATH!" & q
  inner = inner & "& call " & q & finder & q
  inner = inner & "& > " & q & outPath & q & " echo UV_EXE=!UV_EXE!"
  cmd = "cmd.exe /v:on /c " & q & inner & q
  sh.Run cmd, SW_HIDE, True
  If fso.FileExists(outPath) Then
    Set ts = fso.OpenTextFile(outPath, 1, False)
    If Not ts.AtEndOfStream Then line = ts.ReadLine
    ts.Close
  End If
  DeleteIfExists outPath
  If Left(line, 7) = "UV_EXE=" Then line = Trim(Mid(line, 8)) Else line = ""
  If line <> "" Then
    If fso.FileExists(line) Then FindUv = line
  End If
End Function

Function ServerCommand()
  Dim inner
  inner = "cd /d " & q & dir & q
  inner = inner & "& title Local HTML Reader"
  inner = inner & "& set " & q & "LHR_WEBVIEW_LOG=" & logPath & q
  inner = inner & "& echo Starting the local server in a WebView2 window, not a browser tab."
  inner = inner & "& echo Close the app window to stop. You can still use start-browser.vbs for the browser."
  inner = inner & "& echo This console is minimized. Restore Local HTML Reader from the taskbar for logs."
  inner = inner & "& echo http://127.0.0.1:8766"
  ' Full path to uv.exe, then python -m lhr. Never the unsigned lhr.exe stub.
  inner = inner & "& " & q & uvExe & q & " run python -m lhr serve --webview"
  ServerCommand = inner
End Function

Function RunMinimized(inner)
  Dim cmd
  cmd = "cmd.exe /c " & q & inner & q
  RunMinimized = sh.Run(cmd, SW_SHOWMINNOACTIVE, True)
End Function

Sub StartSplash()
  Dim splash, owner, already, age
  splash = dir & "\lhr\assets\splash.hta"
  owner = sh.ExpandEnvironmentStrings("%TEMP%\lhr-splash.owner")
  If Not fso.FileExists(splash) Then Exit Sub
  already = False
  If fso.FileExists(owner) Then
    age = DateDiff("s", fso.GetFile(owner).DateLastModified, Now)
    already = (age >= 0 And age < 30)
  End If
  If Not already Then
    fso.CreateTextFile(owner, True).Close
    sh.Run "mshta.exe " & q & splash & q, 1, False
  End If
End Sub

Sub WriteLogHeader(uv)
  Dim ts
  Set ts = fso.CreateTextFile(logPath, True, False)
  ts.WriteLine "start-webview.vbs  " & Now
  ts.WriteLine "uv: " & uv
  ts.WriteLine "LHR_WEBVIEW_GPU=" & gpu
  ts.Close
End Sub

Sub LogLine(text)
  Dim ts
  Set ts = fso.OpenTextFile(logPath, 8, True)
  ts.WriteLine text
  ts.Close
End Sub

Function TempDir()
  Dim temp
  temp = sh.ExpandEnvironmentStrings("%TEMP%")
  If temp = "" Or temp = "%TEMP%" Then temp = sh.ExpandEnvironmentStrings("%TMP%")
  If temp = "" Or temp = "%TMP%" Then temp = "C:\Windows\Temp"
  TempDir = temp
End Function

Sub DeleteIfExists(path)
  If fso.FileExists(path) Then
    On Error Resume Next
    fso.DeleteFile path, True
    On Error GoTo 0
  End If
End Sub
