' WebView2 launcher. Self-contained: it does not call another start script.
' The helper console starts minimized. 7 = SW_SHOWMINNOACTIVE.
' Splash (lhr\assets\splash.hta) is guarded by %TEMP%\lhr-splash.owner for 30 seconds
' so a second window does not flash a new splash. Python sees that marker and skips its own.
' Python and libraries ship under runtime\. This process PYTHONPATH is replaced
' so an older ambient value cannot shadow the bundled libraries.
Option Explicit

Const SW_SHOWMINNOACTIVE = 7

Dim fso, sh, env, dir, q, rc, logPath, gpu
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

WriteLogHeader
If Not RuntimeReady() Then
  LogLine "The bundled Python runtime or the app page is missing."
  LogLine MissingRuntimeText()
  MsgBox "Local HTML Reader cannot start." & vbCrLf & _
    MissingRuntimeText() & _
    "This copy is incomplete. Re-extract a fresh copy of the app ZIP.", 16, "Local HTML Reader"
  WScript.Quit 1
End If

StartSplash
' Quotes keep a python.exe path that contains spaces as one program. No cmd.exe wrapper.
' LHR_WEBVIEW_LOG is already on this process, so the child inherits it.
sh.Environment("PROCESS")("PYTHONPATH") = dir & ";" & dir & "\runtime\site-packages"
rc = sh.Run(q & dir & "\runtime\python\python.exe" & q & " -s -m lhr serve --webview", SW_SHOWMINNOACTIVE, True)
LogLine "start-webview.vbs: app exited with code " & rc
If rc <> 0 Then
  MsgBox "Local HTML Reader failed to start (code " & rc & ")." & vbCrLf & _
    "Close any open Local HTML Reader window and its minimized console, then try again.", 16, "Local HTML Reader"
End If
WScript.Quit rc

Function RuntimeReady()
  RuntimeReady = fso.FileExists(dir & "\runtime\python\python.exe") _
    And fso.FolderExists(dir & "\runtime\site-packages") _
    And fso.FileExists(dir & "\frontend\dist\index.html")
End Function

Function MissingRuntimeText()
  Dim text
  text = ""
  If Not fso.FileExists(dir & "\runtime\python\python.exe") Then
    text = text & "runtime\python\python.exe is missing." & vbCrLf
  End If
  If Not fso.FolderExists(dir & "\runtime\site-packages") Then
    text = text & "runtime\site-packages is missing." & vbCrLf
  End If
  If Not fso.FileExists(dir & "\frontend\dist\index.html") Then
    text = text & "frontend\dist\index.html is missing." & vbCrLf
  End If
  MissingRuntimeText = text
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

Sub WriteLogHeader()
  Dim ts
  Set ts = fso.CreateTextFile(logPath, True, False)
  ts.WriteLine "start-webview.vbs  " & Now
  ts.WriteLine "python: " & dir & "\runtime\python\python.exe"
  ts.WriteLine "LHR_WEBVIEW_GPU=" & gpu
  ts.Close
End Sub

Sub LogLine(text)
  Dim ts
  Set ts = fso.OpenTextFile(logPath, 8, True)
  ts.WriteLine text
  ts.Close
End Sub
