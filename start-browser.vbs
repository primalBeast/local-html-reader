' Browser launcher. Self-contained: it does not call another start script.
' The helper console starts minimized. 7 = SW_SHOWMINNOACTIVE.
Option Explicit

Const SW_HIDE = 0
Const SW_SHOWMINNOACTIVE = 7

Dim fso, sh, dir, q, uvExe, rc
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
q = Chr(34)
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir

If Not AppInstalled() Then
  MsgBox "Local HTML Reader is not installed yet." & vbCrLf & _
    "The .venv folder or frontend\dist\index.html is missing." & vbCrLf & _
    "Double-click install.cmd first.", 16, "Local HTML Reader"
  WScript.Quit 1
End If

uvExe = FindUv()
If uvExe = "" Then
  MsgBox "uv.exe was not found." & vbCrLf & _
    "Double-click install.cmd first.", 16, "Local HTML Reader"
  WScript.Quit 1
End If

' Already listening on :8766: reuse it only when /health reports this copy's version.
' A different build on the same port must not be opened as if it were this one.
If PortListening() Then
  If HealthVersionMatches() Then
    sh.Run "http://127.0.0.1:8766", 1, False
    WScript.Quit 0
  End If
  MsgBox "An older or different version of Local HTML Reader is still running on port 8766." & vbCrLf & _
    "Close any open Local HTML Reader window and its minimized console first, then try again.", 48, "Local HTML Reader"
  WScript.Quit 1
End If

' Quotes keep a uv.exe path that contains spaces as one program. No cmd.exe wrapper.
rc = sh.Run("""" & uvExe & """ run python -m lhr serve --open", SW_SHOWMINNOACTIVE, True)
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

Function PortListening()
  Dim sys, netstat, findstr, inner, cmd
  sys = sh.ExpandEnvironmentStrings("%SystemRoot%")
  If sys = "" Or sys = "%SystemRoot%" Then sys = "C:\Windows"
  netstat = sys & "\System32\netstat.exe"
  findstr = sys & "\System32\findstr.exe"
  inner = q & netstat & q & " -ano | " & q & findstr & q & " " & q & ":8766" & q
  inner = inner & " | " & q & findstr & q & " " & q & "LISTENING" & q & " >nul"
  cmd = "cmd.exe /s /c " & q & inner & q
  PortListening = (sh.Run(cmd, SW_HIDE, True) = 0)
End Function


Function HealthVersionMatches()
  Dim wanted, body, running
  HealthVersionMatches = False
  wanted = PackagedVersion()
  If wanted = "" Then Exit Function
  body = HttpGet("http://127.0.0.1:8766/health")
  running = JsonVersion(body)
  If running = "" Then Exit Function
  HealthVersionMatches = (running = wanted)
End Function

Function PackagedVersion()
  Dim path, ts, line, marker, rest, pos
  PackagedVersion = ""
  path = dir & "\pyproject.toml"
  If Not fso.FileExists(path) Then Exit Function
  Set ts = fso.OpenTextFile(path, 1, False)
  marker = "version = " & Chr(34)
  Do Until ts.AtEndOfStream
    line = Trim(ts.ReadLine)
    If Left(line, Len(marker)) = marker Then
      rest = Mid(line, Len(marker) + 1)
      pos = InStr(rest, Chr(34))
      If pos > 1 Then PackagedVersion = Left(rest, pos - 1)
      Exit Do
    End If
  Loop
  ts.Close
End Function

Function JsonVersion(body)
  Dim key, pos, rest
  JsonVersion = ""
  If body = "" Then Exit Function
  key = Chr(34) & "version" & Chr(34)
  pos = InStr(1, body, key, vbTextCompare)
  If pos = 0 Then Exit Function
  rest = Mid(body, pos + Len(key))
  pos = InStr(rest, ":")
  If pos = 0 Then Exit Function
  rest = LTrim(Mid(rest, pos + 1))
  If Left(rest, 1) <> Chr(34) Then Exit Function
  rest = Mid(rest, 2)
  pos = InStr(rest, Chr(34))
  If pos < 2 Then Exit Function
  JsonVersion = Left(rest, pos - 1)
End Function

Function HttpGet(url)
  Dim http, status
  HttpGet = ""
  Set http = Nothing
  On Error Resume Next
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  If Err.Number <> 0 Or http Is Nothing Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  ' SXH_PROXY_SET_DIRECT: a corporate proxy must not answer for 127.0.0.1.
  http.setProxy 1
  If Err.Number <> 0 Then Err.Clear
  http.setTimeouts 3000, 3000, 3000, 3000
  If Err.Number <> 0 Then Err.Clear
  http.Open "GET", url, False
  http.Send
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  status = http.Status
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  On Error GoTo 0
  If status <> 200 Then Exit Function
  HttpGet = http.responseText
End Function
