; An agent's connector or the background one may be running node.exe. Windows lets a running program be renamed, not replaced, so it
; is moved aside, and cleared away by the next install. dist and web go whole, so no file from an older version stays.
!macro NSIS_HOOK_PREINSTALL
  Delete "$INSTDIR\app\node.exe.old-*"
  IfFileExists "$INSTDIR\app\node.exe" 0 +3
    System::Call 'kernel32::GetTickCount()i.r9'
    Rename "$INSTDIR\app\node.exe" "$INSTDIR\app\node.exe.old-$9"
  RMDir /r "$INSTDIR\app\dist"
  RMDir /r "$INSTDIR\app\web"
!macroend

; "kaution:" opens a case from a notification
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\kaution" "" "URL:Kaution"
  WriteRegStr HKCU "Software\Classes\kaution" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\kaution\DefaultIcon" "" '"$INSTDIR\Kaution.exe",0'
  WriteRegStr HKCU "Software\Classes\kaution\shell\open\command" "" '"$INSTDIR\Kaution.exe" "%1"'
!macroend

; The background one is stopped and its sign-in entries taken away, as the files they start are about to go (app/leave.mjs).
; An update by the app itself removes nothing. Your records in .kaution stay
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    nsExec::Exec '"$INSTDIR\app\node.exe" --disable-warning=ExperimentalWarning "$INSTDIR\app\leave.mjs"'
    DeleteRegKey HKCU "Software\Classes\kaution"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    Delete "$INSTDIR\app\node.exe.old-*"
    RMDir "$INSTDIR\app"
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
