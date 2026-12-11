; 大罗 Windows NSIS 安装器（由 CI 的 makensis 调用）。
; 输入由 /D 传入：VERSION / SOURCE_DIR / OUT_FILE。
Unicode true
!include "MUI2.nsh"

!ifndef VERSION
  !define VERSION "0.0.0"
!endif
!ifndef SOURCE_DIR
  !define SOURCE_DIR "..\..\release\大罗-win32-x64"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "..\..\release\daluo-win-x64-setup.exe"
!endif

Name "大罗"
OutFile "${OUT_FILE}"
InstallDir "$PROGRAMFILES64\大罗"
InstallDirRegKey HKLM "Software\Daluo" "Install_Dir"
RequestExecutionLevel admin
SetCompressor /SOLID lzma

!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "大罗" SecMain
  SetOutPath "$INSTDIR"
  File /r "${SOURCE_DIR}\*.*"

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\大罗.lnk" "$INSTDIR\大罗.exe"
  CreateDirectory "$SMPROGRAMS\大罗"
  CreateShortcut "$SMPROGRAMS\大罗\大罗.lnk" "$INSTDIR\大罗.exe"
  CreateShortcut "$SMPROGRAMS\大罗\卸载大罗.lnk" "$INSTDIR\Uninstall.exe"

  WriteRegStr HKLM "Software\Daluo" "Install_Dir" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Daluo" "DisplayName" "大罗"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Daluo" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Daluo" "Publisher" "AZSs"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Daluo" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Daluo" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Daluo" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Daluo" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\大罗.lnk"
  Delete "$SMPROGRAMS\大罗\大罗.lnk"
  Delete "$SMPROGRAMS\大罗\卸载大罗.lnk"
  RMDir "$SMPROGRAMS\大罗"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\Daluo"
  DeleteRegKey HKLM "Software\Daluo"
SectionEnd
