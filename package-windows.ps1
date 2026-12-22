# Run in PowerShell 7 on 64-bit Windows with Rust MSVC, Windows SDK and Node.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$version = (Get-Content Cargo.toml | Select-String '^version = "([^"]+)"' | Select-Object -First 1).Matches[0].Groups[1].Value
if ((rustc -vV) -notcontains 'host: x86_64-pc-windows-msvc') { throw 'Use x86_64-pc-windows-msvc Rust.' }
npm.cmd ci
if ($LASTEXITCODE) { throw 'npm ci failed' }
npm.cmd run build
if ($LASTEXITCODE) { throw 'Frontend build failed' }

# Reuse the PNG frames already included in the macOS icon.
New-Item -Type Directory -Force target,dist | Out-Null
@'
const fs = require('fs');
const data = fs.readFileSync('assets/Nevernote.icns');
const frames = [];
for (let i=8; i<data.length;) {
  const len = data.readUInt32BE(i+4);
  if (len < 8 || i+len>data.length) throw Error('Invalid ICNS');
  if (['ic11','ic12','ic07','ic08'].includes(data.toString('ascii',i,i+4)))
    frames.push(data.subarray(i+8,i+len));
  i+=len;
}
if (frames.length !== 4) throw Error('Missing icon frames');
const header = Buffer.alloc(6+16*frames.length);
header.writeUInt16LE(1,2);
header.writeUInt16LE(frames.length,4);
let offset = header.length;
frames.forEach((png,i)=>{
  const pos = 6+i*16;
  header[pos] = header[pos+1] = png.readUInt32BE(16)%256;
  header.writeUInt16LE(1,pos+4);
  header.writeUInt16LE(32,pos+6);
  header.writeUInt32LE(png.length,pos+8);
  header.writeUInt32LE(offset,pos+12);
  offset+=png.length;
});
fs.writeFileSync('target/Nevernote.ico', Buffer.concat([header,...frames]));
'@ | node
if ($LASTEXITCODE) { throw 'Icon conversion failed' }
$rc = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\rc.exe" | Sort-Object FullName | Select-Object -Last 1
if (!$rc) { throw 'Install the Windows SDK.' }
'1 ICON "target/Nevernote.ico"' | Set-Content target/Nevernote.rc -Encoding ascii
& $rc.FullName /nologo /fo target/Nevernote.res target/Nevernote.rc
if ($LASTEXITCODE) { throw 'Resource compilation failed' }
cargo rustc --locked --release --bin nevernote -- -C "link-arg=$PSScriptRoot\target\Nevernote.res"
if ($LASTEXITCODE) { throw 'Windows build failed' }

$base = "Nevernote-$version-windows-x64-portable"
$stage = New-Item -ItemType Directory -Path "target/$base" -Force
Copy-Item target/release/nevernote.exe "$stage/Nevernote.exe"
@"
Nevernote $version for Windows 10/11 x64

Extract this ZIP and run Nevernote.exe. No Nevernote installer or admin access is required.
The app uses Microsoft Edge WebView2 Runtime. If missing, install the Evergreen Runtime
from https://developer.microsoft.com/microsoft-edge/webview2/ first.

Your notes and settings are stored in %USERPROFILE%\.nevernote, separately from the EXE.
Back up your database before moving to another PC. Use Settings > Sync for S3 or R2 restore.
Ctrl+N creates a note, Ctrl+Shift+F searches, Ctrl+F finds text and Ctrl+, opens Settings.
"@ | Set-Content "$stage/README.txt" -Encoding utf8
Compress-Archive -Path "$stage/Nevernote.exe","$stage/README.txt" -DestinationPath "dist/$base.zip" -Force
$hash = (Get-FileHash "dist/$base.zip" -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $base.zip" | Set-Content "dist/$base.zip.sha256" -Encoding ascii
