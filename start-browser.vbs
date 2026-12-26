' Browser launcher. Self-contained: it does not call another start script.
' The helper console starts minimized. 7 = SW_SHOWMINNOACTIVE.
' Python and libraries ship under runtime\. This process PYTHONPATH is replaced
' so an older ambient value cannot shadow the bundled libraries.
Option Explicit

Const SW_HIDE = 0
Const SW_SHOWMINNOACTIVE = 7

Dim fso, sh, dir, q, rc
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
q = Chr(34)
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir

If Not RuntimeReady() Then
  MsgBox "Local HTML Reader cannot start." & vbCrLf & _
    MissingRuntimeText() & _
    "This copy is incomplete. Re-extract a fresh copy of the app ZIP.", 16, "Local HTML Reader"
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

' Quotes keep a python.exe path that contains spaces as one program. No cmd.exe wrapper.
sh.Environment("PROCESS")("PYTHONPATH") = dir & ";" & dir & "\runtime\site-packages"
rc = sh.Run(q & dir & "\runtime\python\python.exe" & q & " -s -m lhr serve --open", SW_SHOWMINNOACTIVE, True)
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
