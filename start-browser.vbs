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

rc = RunMinimized(ServerCommand())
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

Function PortListening()
  Dim sys, netstat, findstr, inner, cmd
  sys = sh.ExpandEnvironmentStrings("%SystemRoot%")
  If sys = "" Or sys = "%SystemRoot%" Then sys = "C:\Windows"
  netstat = sys & "\System32\netstat.exe"
  findstr = sys & "\System32\findstr.exe"
  inner = q & netstat & q & " -ano | " & q & findstr & q & " " & q & ":8766" & q
  inner = inner & " | " & q & findstr & q & " " & q & "LISTENING" & q & " >nul"
  cmd = "cmd.exe /c " & q & inner & q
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

Function ServerCommand()
  Dim inner
  inner = "cd /d " & q & dir & q
  inner = inner & "& title Local HTML Reader"
  inner = inner & "& echo Starting local server and opening the browser."
  inner = inner & "& echo Leave this window open while you use the app."
  inner = inner & "& echo Press Ctrl+C to stop."
  inner = inner & "& echo http://127.0.0.1:8766"
  ' Full path to uv.exe, then python -m lhr. Never the unsigned lhr.exe stub.
  inner = inner & "& " & q & uvExe & q & " run python -m lhr serve --open"
  ServerCommand = inner
End Function

Function RunMinimized(inner)
  Dim cmd
  cmd = "cmd.exe /c " & q & inner & q
  RunMinimized = sh.Run(cmd, SW_SHOWMINNOACTIVE, True)
End Function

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
