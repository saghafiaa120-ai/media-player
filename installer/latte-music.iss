[Setup]
AppId={{1BA9C442-0FCC-4599-B985-B423682A2F51}
AppName=Latte Music
AppVersion={#AppVersion}
AppPublisher=Latte Music contributors
AppPublisherURL=https://github.com/saghafiaa120-ai/media-player
DefaultDirName={localappdata}\Programs\Latte Music
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\dist
OutputBaseFilename=LatteMusic-Setup-x64
SetupIconFile=latte-music.ico
UninstallDisplayIcon={app}\latte-music.ico
WizardStyle=modern
Compression=lzma2
SolidCompression=yes

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#AppBinary}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#WebViewLoader}"; DestDir: "{app}"; Flags: ignoreversion
Source: "latte-music.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Latte Music"; Filename: "{app}\lattemusic.exe"; Parameters: "--app"; IconFilename: "{app}\latte-music.ico"
Name: "{autodesktop}\Latte Music"; Filename: "{app}\lattemusic.exe"; Parameters: "--app"; IconFilename: "{app}\latte-music.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\lattemusic.exe"; Parameters: "--app"; Description: "{cm:LaunchProgram,Latte Music}"; Flags: nowait postinstall skipifsilent

[Code]
const
  WebViewClient = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  BootstrapperName = 'MicrosoftEdgeWebview2Setup.exe';
  BootstrapperUrl = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';

function HasWebView2At(Root: Integer): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(Root, WebViewClient, 'pv', Version)
    and (Version <> '') and (Version <> '0.0.0.0');
end;

function HasWebView2(): Boolean;
begin
  Result := HasWebView2At(HKLM32) or HasWebView2At(HKCU);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ExitCode: Integer;
begin
  Result := '';
  if HasWebView2() then
    Exit;

  try
    DownloadTemporaryFile(BootstrapperUrl, BootstrapperName, '', nil);
  except
    Result := 'Could not download Microsoft Edge WebView2. Check your internet connection and retry.';
    Exit;
  end;
  WizardForm.StatusLabel.Caption := 'Installing Microsoft Edge WebView2 Runtime...';
  if not Exec(ExpandConstant('{tmp}\' + BootstrapperName), '/silent /install',
    '', SW_HIDE, ewWaitUntilTerminated, ExitCode) then
  begin
    Result := 'Could not start the Microsoft Edge WebView2 installer.';
    Exit;
  end;
  if not HasWebView2() then
    Result := 'Microsoft Edge WebView2 is required. Check your internet connection and retry. '
      + '(WebView2 exit code ' + IntToStr(ExitCode) + ')';
end;
