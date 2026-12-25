; Before an upgrade and before uninstall: stop the app, the elevated TUN helper
; (its job object then stops sing-box) and restore the WinINet proxy only if it
; is still the one the app assigned. `--restore-proxy` starts no window.

!macro NSIS_HOOK_PREINSTALL
  nsExec::ExecToLog 'taskkill /F /T /IM vvvion-vpn-helper.exe'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /T /IM vvvion-space-desktop.exe'
  Pop $0
  IfFileExists "$INSTDIR\vvvion-space-desktop.exe" 0 vv_preinstall_proxy_done
    nsExec::ExecToLog '"$INSTDIR\vvvion-space-desktop.exe" --restore-proxy'
    Pop $0
  vv_preinstall_proxy_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog 'taskkill /F /T /IM vvvion-vpn-helper.exe'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /T /IM vvvion-space-desktop.exe'
  Pop $0
  IfFileExists "$INSTDIR\vvvion-space-desktop.exe" 0 vv_preuninstall_proxy_done
    nsExec::ExecToLog '"$INSTDIR\vvvion-space-desktop.exe" --restore-proxy'
    Pop $0
  vv_preuninstall_proxy_done:
!macroend

; An update never creates shortcuts. Copies older than 0.4.0 lived in the user's
; profile, so after an update their shortcuts kept opening the old program. Make the
; common ones here; the app removes the old copy at its first start (legacy.rs).
!macro NSIS_HOOK_POSTINSTALL
  ${If} $UpdateMode = 1
    ${IfNot} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${AndIfNot} ${FileExists} "$SMPROGRAMS\${PRODUCTNAME}\${PRODUCTNAME}.lnk"
      CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}
    SetShellVarContext current
    StrCpy $R9 0
    ${If} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      StrCpy $R9 1
    ${EndIf}
    SetShellVarContext all
    ${If} $R9 = 1
    ${AndIfNot} ${FileExists} "$DESKTOP\${PRODUCTNAME}.lnk"
      CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend
