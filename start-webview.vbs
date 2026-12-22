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
' Quotes keep a uv.exe path that contains spaces as one program. No cmd.exe wrapper.
' LHR_WEBVIEW_LOG is already on this process, so the child inherits it.
rc = sh.Run("""" & uvExe & """ run python -m lhr serve --webview", SW_SHOWMINNOACTIVE, True)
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
  ' Same places scripts\find-uv.cmd checks when it is called with no "deep" argument.
  ' Resolved here so the launcher does not shell out or parse a temp file.
  Dim found
  FindUv = ""
  found = TryUvFile(dir & "\.tools\uv\uv.exe")
  If found <> "" Then
    FindUv = found
    Exit Function
  End If
  found = FirstUvOnPath(ReadProcessPath(), False)
  If found <> "" Then
    FindUv = found
    Exit Function
  End If
  found = TryUvFile(sh.ExpandEnvironmentStrings("%USERPROFILE%\.local\bin\uv.exe"))
  If found <> "" Then
    FindUv = found
    Exit Function
  End If
  found = TryUvFile(sh.ExpandEnvironmentStrings("%USERPROFILE%\.cargo\bin\uv.exe"))
  If found <> "" Then
    FindUv = found
    Exit Function
  End If
  found = TryUvFile(sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\Microsoft\WinGet\Links\uv.exe"))
  If found <> "" Then
    FindUv = found
    Exit Function
  End If
  found = TryUvFile(sh.ExpandEnvironmentStrings("%ProgramFiles%\WinGet\Links\uv.exe"))
  If found <> "" Then
    FindUv = found
    Exit Function
  End If
  found = FirstUvInWinGetPackages(sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\Microsoft\WinGet\Packages"))
  If found <> "" Then
    FindUv = found
    Exit Function
  End If
  found = FirstUvInWinGetPackages(sh.ExpandEnvironmentStrings("%ProgramFiles%\WinGet\Packages"))
  If found <> "" Then
    FindUv = found
    Exit Function
  End If
  ' Saved user Path, only after the places above. Never copied onto PATH.
  found = FirstUvOnPath(ReadUserPath(), True)
  If found <> "" Then FindUv = found
End Function

Function ReadProcessPath()
  Dim value
  ReadProcessPath = ""
  value = ""
  On Error Resume Next
  value = sh.Environment("PROCESS")("PATH")
  If Err.Number <> 0 Then
    Err.Clear
    value = ""
  End If
  On Error GoTo 0
  If value = "" Then
    value = sh.ExpandEnvironmentStrings("%PATH%")
    If value = "%PATH%" Then value = ""
  End If
  ReadProcessPath = value
End Function

Function ReadUserPath()
  Dim raw
  ReadUserPath = ""
  raw = ""
  On Error Resume Next
  raw = sh.RegRead("HKCU\Environment\Path")
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  If IsNull(raw) Or IsEmpty(raw) Or IsArray(raw) Then
    On Error GoTo 0
    Exit Function
  End If
  raw = CStr(raw)
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  On Error GoTo 0
  ReadUserPath = raw
End Function

Function FirstUvOnPath(pathText, doExpand)
  Dim parts, i, folder, found
  FirstUvOnPath = ""
  If pathText = "" Then Exit Function
  parts = Split(pathText, ";")
  For i = 0 To UBound(parts)
    folder = NormalizeDir(parts(i), doExpand)
    If folder <> "" Then
      found = TryUvFile(folder & "\uv.exe")
      If found <> "" Then
        FirstUvOnPath = found
        Exit Function
      End If
    End If
  Next
End Function

Function NormalizeDir(raw, doExpand)
  Dim folder
  NormalizeDir = ""
  folder = Trim(raw)
  If folder = "" Then Exit Function
  If Left(folder, 1) = Chr(34) Then
    folder = Mid(folder, 2)
    If folder <> "" Then
      If Right(folder, 1) = Chr(34) Then folder = Left(folder, Len(folder) - 1)
    End If
    folder = Trim(folder)
  End If
  If folder = "" Then Exit Function
  If doExpand Then folder = sh.ExpandEnvironmentStrings(folder)
  If folder = "" Then Exit Function
  If Right(folder, 1) = "\" Then
    If Len(folder) < 2 Then Exit Function
    folder = Left(folder, Len(folder) - 1)
  End If
  If folder = "" Then Exit Function
  NormalizeDir = folder
End Function

Function TryUvFile(filePath)
  Dim exists
  TryUvFile = ""
  If filePath = "" Then Exit Function
  exists = False
  On Error Resume Next
  exists = fso.FileExists(filePath)
  If Err.Number <> 0 Then
    Err.Clear
    exists = False
  End If
  On Error GoTo 0
  If exists Then TryUvFile = filePath
End Function

Function FirstUvInWinGetPackages(packagesDir)
  ' One folder of astral-sh.uv*, then uv.exe in that folder or one child folder.
  Dim folder, subf, found
  FirstUvInWinGetPackages = ""
  If packagesDir = "" Then Exit Function
  Set folder = Nothing
  On Error Resume Next
  If Not fso.FolderExists(packagesDir) Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  Set folder = fso.GetFolder(packagesDir)
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  On Error GoTo 0
  If folder Is Nothing Then Exit Function
  For Each subf In folder.SubFolders
    If LCase(Left(subf.Name, 12)) = "astral-sh.uv" Then
      found = TryUvFile(subf.Path & "\uv.exe")
      If found <> "" Then
        FirstUvInWinGetPackages = found
        Exit Function
      End If
      found = UvInChildFolders(subf)
      If found <> "" Then
        FirstUvInWinGetPackages = found
        Exit Function
      End If
    End If
  Next
End Function

Function UvInChildFolders(parentFolder)
  ' On Error around For Each can spin forever, so only the collection lookup is guarded.
  Dim subs, child, found
  UvInChildFolders = ""
  Set subs = Nothing
  On Error Resume Next
  Set subs = parentFolder.SubFolders
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  On Error GoTo 0
  If subs Is Nothing Then Exit Function
  For Each child In subs
    found = TryUvFile(child.Path & "\uv.exe")
    If found <> "" Then
      UvInChildFolders = found
      Exit Function
    End If
  Next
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
