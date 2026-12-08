[CmdletBinding()]
param([switch]$PreviewOnly)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version 2.0
if ([Environment]::MachineName -ine 'POSSRV') { throw 'Install this receiver on POS1 branch 003.' }

$encrypted = Join-Path $PSScriptRoot 'store-close.dpapi'
$seed = Join-Path $PSScriptRoot 'store-close.seed'
if ([IO.File]::Exists($seed)) {
    $key = [IO.File]::ReadAllText($seed).Trim()
    if ($key -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid branch 003 receiver credential.' }
    $cipher = ConvertFrom-SecureString (ConvertTo-SecureString $key -AsPlainText -Force)
    [IO.File]::WriteAllText($encrypted, $cipher)
    [IO.File]::Delete($seed)
}
$secure = ConvertTo-SecureString ([IO.File]::ReadAllText($encrypted))
try {
    $env:STORE_CLOSE_003_RECEIVER_KEY = [Net.NetworkCredential]::new('', $secure).Password
    $arguments = @{
        Branch='003'; Mode='Poll'; SqlInstance='SQLEXPRESS'; Database='AdaAcc'
        ExpectedSqlServer='POSSRV\SQLEXPRESS'; WarehouseCode='001'; Calendar='Gregorian'
        RegisterTables=@('TSHD001','TSHD002'); Operator='dao1'
    }
    if (!$PreviewOnly) { $arguments.EnableApply = $true }
    & (Join-Path $PSScriptRoot 'Receive-StoreClose004Preview.ps1') @arguments
} finally {
    $secure.Dispose()
    Remove-Item Env:\STORE_CLOSE_003_RECEIVER_KEY -ErrorAction SilentlyContinue
}
