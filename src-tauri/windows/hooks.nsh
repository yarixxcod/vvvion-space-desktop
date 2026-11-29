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