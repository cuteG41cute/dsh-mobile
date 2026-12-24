Option Explicit
' Supervises one local service: run it, and if it exits, run it again.
'
' Design note -- keep this dumb. Three earlier versions failed on this machine:
'   * a WinHttp probe loop: the COM call hangs under wscript, so the loop never reached
'     the spawn branch at all (service stayed down, log stayed empty);
'   * Win32_Process.Create via WMI: silently does nothing when called from wscript here;
'   * WScript.Shell.Run with a redirected cmd line: silently does nothing.
' What DOES work (verified): WScript.Shell.Run with a plain quoted command line. So this
' script has exactly one moving part, and it logs every state change to watchdog.log.
'
' ASCII ONLY: VBScript reads .vbs with the system ANSI codepage, and CJK bytes in comments
' can decode into a stray quote that swallows the next line.
Dim fso, sh, base, node, q, cmdLine, logPath, rc, note, lastNote
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
base = fso.GetParentFolderName(WScript.ScriptFullName)
node = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(node) Then node = "node.exe"
q = Chr(34)
' 2026-11-13: upstream is auto-discovered by the bridge itself (multiple dsh
' instances may run on this PC); do NOT hardcode a port here.
cmdLine = q & node & q & " " & q & base & "\bridge.cjs" & q & " --quiet"
logPath = base & "\watchdog.log"

lastNote = ""
LogLine "watchdog up (dsh-mobile-bridge :8099)"
Do
  rc = sh.Run(cmdLine, 0, True)
  If rc = 2 Then
    note = "port already in use - another instance is serving; retrying in 30s"
  ElseIf rc = 0 Then
    note = "service exited cleanly (rc=0); restarting in 5s"
  Else
    note = "service exited rc=" & rc & "; restarting in 5s"
  End If
  If note <> lastNote Then
    LogLine note
    lastNote = note
  End If
  If rc = 2 Then
    WScript.Sleep 30000
  Else
    WScript.Sleep 5000
  End If
Loop

Sub LogLine(text)
  On Error Resume Next
  Dim f
  If fso.FileExists(logPath) Then
    If fso.GetFile(logPath).Size > 262144 Then fso.DeleteFile logPath
  End If
  Set f = fso.OpenTextFile(logPath, 8, True)
  f.WriteLine Now & "  " & text
  f.Close
  On Error GoTo 0
End Sub
