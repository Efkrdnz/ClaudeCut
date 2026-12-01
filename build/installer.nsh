; ARK VIDEO uninstaller extras. Your data lives outside the program folder (%APPDATA%\ark-video), so a plain
; uninstall keeps it for the next install. On a real uninstall (not an auto-update) we offer to free the space.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; Updates the app downloaded and no longer needs
    RMDir /r "$LOCALAPPDATA\ark-video-updater"

    MessageBox MB_YESNO|MB_ICONQUESTION "Also delete the AI vision pack and download caches?$\r$\n$\r$\nThis can free several GB (PyTorch, SAM 2, uv's download cache, thumbnails). It can be downloaded again later." /SD IDNO IDNO ark_keep_pack
      RMDir /r "$APPDATA\ark-video\vision-pack"
      RMDir /r "$APPDATA\ark-video\cache"
      RMDir /r "$APPDATA\ark-video\media\cache"
      RMDir /r "$LOCALAPPDATA\uv\cache"
    ark_keep_pack:

    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Also delete ALL your ARK VIDEO data?$\r$\n$\r$\nThis removes your projects, edits, imported and recorded media, exports, settings and saved connections in:$\r$\n$APPDATA\ark-video$\r$\n$\r$\nChoose No to keep them for when you reinstall." /SD IDNO IDNO ark_keep_data
      RMDir /r "$APPDATA\ark-video"
    ark_keep_data:
  ${endIf}
!macroend
