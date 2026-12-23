$ErrorActionPreference = 'Stop'
$stage = $env:NN_STAGE
$app = $env:NN_APP
$new = Join-Path $stage 'Nevernote.exe'
$old = Join-Path $stage 'previous.exe'
$parent = Get-Process -Id $env:NN_PID
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($env:NN_ZIP)
try {
    $entry = $zip.GetEntry('Nevernote.exe')
    if (!$entry -or $entry.Length -gt 268435456) { throw 'Invalid package' }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $new)
} finally { $zip.Dispose() }
[Console]::WriteLine('ready')
if ([Console]::ReadLine() -ne 'install') { exit 1 }
try {
    if (!$parent.WaitForExit(30000)) { throw 'Nevernote is still running.' }
    [IO.File]::Replace($new, $app, $old)
    $started = Start-Process -FilePath $app -WorkingDirectory (Split-Path $app) -PassThru
    if ($started.WaitForExit(2000)) { throw 'Startup failed.' }
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
} catch {
    if ($parent.HasExited) {
        if (Test-Path -LiteralPath $old) { [IO.File]::Replace($old, $app, $null) }
        Start-Process -FilePath $app -WorkingDirectory (Split-Path $app)
    }
    Add-Type -AssemblyName System.Windows.Forms
    [Windows.Forms.MessageBox]::Show('The new version could not be installed. Check the application folder and try again.', 'Nevernote update failed')
}
