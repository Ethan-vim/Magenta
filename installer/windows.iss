; The Windows installer, made with Inno Setup 6 from the app that `npm run package` made on Windows:
;   iscc /DVersion=0.1.0 installer\windows.iss
; It writes out\Magenta-<version>-Setup.exe.

[Setup]
; Never change AppId: Windows knows by it that a newer version replaces this one.
AppId={{3F3D6D18-E2B1-4ADA-99BF-B0584D6DC724}
AppName=Magenta
AppVersion={#Version}
AppVerName=Magenta {#Version}
AppPublisher=Ethan Hu
AppPublisherURL=https://github.com/Ethan-vim/Magenta
VersionInfoVersion={#Version}
WizardStyle=modern
SetupIconFile=installer\icon.ico
UninstallDisplayIcon={app}\Magenta.exe
SourceDir=..
OutputDir=out
OutputBaseFilename=Magenta-{#Version}-Setup
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
; Windows 10, the oldest that Electron runs on.
MinVersion=10.0
; Only for the user who runs it, so it needs no administrator.
PrivilegesRequired=lowest
DefaultDirName={autopf}\Magenta
DisableDirPage=no
DisableProgramGroupPage=yes

[Tasks]
Name: desktopicon; Description: "{cm:CreateDesktopIcon}"; Flags: unchecked

[Files]
Source: "out\Magenta-win32-x64\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Magenta"; Filename: "{app}\Magenta.exe"
Name: "{autodesktop}\Magenta"; Filename: "{app}\Magenta.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Magenta.exe"; Description: "{cm:LaunchProgram,Magenta}"; Flags: nowait postinstall skipifsilent
