[CmdletBinding()]
param([Parameter(Mandatory)][string]$DestinationDirectory)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
$source = Join-Path $PSScriptRoot '../apps/stock-count-relay/004'
$destination = [IO.Directory]::CreateDirectory($DestinationDirectory).FullName
$encoding = [Text.UTF8Encoding]::new($true)

foreach ($file in 'Run-StockCount004.ps1','Read-StockCard004.sql','Install-StockCount004Writer.sql','StockCount004Job.psm1') {
    $text = [IO.File]::ReadAllText((Join-Path $source $file))
    $text = $text.Replace('SERVER004','POSSRV').Replace('004','003')
    if ($file -eq 'Run-StockCount004.ps1') {
        $oldLogs = 'C:\Users\Administrator\Desktop\RxAuu\apps\adapos-sync\logs'
        if (!$text.Contains($oldLogs)) { throw 'Cannot locate the Morning log setting in the source runner.' }
        $text = $text.Replace($oldLogs, 'C:\Users\Administrator\Desktop\RxAuu\SC-StockDay-Ordering\apps\adapos-sync\logs')
        $entry = @'
try {
    if ($Mode -in 'Install','Preflight') { Check-Writer; exit 0 }
'@
        $verified = @'
try {
    if ($Mode -in 'Install','Preflight') { Check-Writer; exit 0 }
    # POSSRV is also used by another branch. Verify Ada identity before claiming or starting Morning.
    $identity = Open-003Sql
    $identity.Dispose()
'@
        $text = $text.Replace([string][char]13 + [char]10, [string][char]10)
        $entry = $entry.Replace([string][char]13 + [char]10, [string][char]10)
        $verified = $verified.Replace([string][char]13 + [char]10, [string][char]10)
        if (!$text.Contains($entry)) { throw 'Cannot locate the runner entry point.' }
        $text = $text.Replace($entry,$verified)
    }
    if ($file -eq 'Install-StockCount004Writer.sql') {
        $marker = 'IF @Apply = 1 AND ('
        if (!$text.Contains($marker)) { throw 'Cannot locate the Apply guard in the source writer.' }
        $shiftGuard = @'
IF @Apply = 1 AND (
       EXISTS (SELECT 1 FROM dbo.TPSTLogIn WHERE FTLogStatus='1' AND ISNULL(FTPosCode,'')<>'')
    OR EXISTS (SELECT 1 FROM dbo.TPSTLogInSub WHERE FTLogStatus='1' AND ISNULL(FTPosCode,'')<>'')
)
BEGIN
    RAISERROR('Close all branch 003 register shifts before saving stock counts.',16,1);
    RETURN;
END;

'@
        $text = $text.Replace($marker, $shiftGuard + [Environment]::NewLine + $marker)
    }
    [IO.File]::WriteAllText((Join-Path $destination $file.Replace('004','003')), $text, $encoding)
}
