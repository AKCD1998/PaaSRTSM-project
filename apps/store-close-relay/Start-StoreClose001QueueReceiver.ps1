[CmdletBinding()]
param([switch]$PreviewOnly)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version 2.0
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$install = Split-Path -Parent $PSScriptRoot
Import-Module (Join-Path $install 'StoreRelayInstaller.psm1') -ErrorAction Stop
$profilePath = Join-Path $install 'profile.json'
Test-RelayPrivatePath $install
Test-RelayPrivatePath $PSScriptRoot
Test-RelayPrivatePath $profilePath
$settings = [IO.File]::ReadAllText($profilePath) | ConvertFrom-Json
$profile = $settings.profile
if (!$profile.bundled -or $profile.branch -cne '001' -or $profile.machine -ine 'SC_001' -or
    [Environment]::MachineName -ine 'SC_001' -or (Get-RelayInstallPath '001') -ine $install -or
    $profile.instance -ine 'SQLEXPRESS' -or $profile.database -cne 'AdaAcc' -or
    $profile.expectedServer -ine 'SC_001\SQLEXPRESS' -or $profile.warehouse -cne '001') {
    throw 'The branch 001 Retail receiver is installed on the wrong POS, database or warehouse.'
}

$statusFile = Join-Path $PSScriptRoot 'receiver-status.json'
$status = @{ branchCode='001'; warehouseCode='001'; hostName=[Environment]::MachineName;
    at=[datetimeoffset]::UtcNow.ToString('o'); previewOnly=$PreviewOnly.IsPresent }
try {
    Add-Type -AssemblyName System.Security
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect(
        [Convert]::FromBase64String($settings.keys), $null, 'LocalMachine')
    try { $keys = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json }
    finally { [Array]::Clear($bytes, 0, $bytes.Length) }

    $env:STORE_CLOSE_001_RECEIVER_KEY = $keys.receiver
    $arguments = @{
        Branch='001'; Mode='Poll'; RequireClosedShifts=$true; SqlInstance=$profile.instance
        Database=$profile.database; ExpectedSqlServer=$profile.expectedServer; WarehouseCode=$profile.warehouse
        Calendar='Gregorian'; RegisterTables=@('TSHD001','TSHD002'); Operator=$profile.operator
        StateDirectory=(Join-Path $install 'receipts')
    }
    if ($PreviewOnly) { $arguments.CompactPreview = $true }
    else { $arguments.EnableApply = $true }
    $result = @(& (Join-Path $PSScriptRoot 'Receive-StoreClose004Preview.ps1') @arguments)
    $status.status = 'polled'
    if ($result.Count) {
        $receipt = $result[-1] | ConvertFrom-Json
        if ($receipt.PSObject.Properties['jobId']) { $status.jobId = $receipt.jobId }
        if ($receipt.PSObject.Properties['status']) { $status.receiptStatus = $receipt.status }
    }
    Save-RelayJson $statusFile $status
    if (!$PreviewOnly) {
        $day = [datetimeoffset]::UtcNow.ToOffset([timespan]::FromHours(7)).ToString(
            'yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)
        $dayFile = Join-Path $install "day-$day.json"
        $nightly = Join-Path $install 'Invoke-NightlyStoreRelay.ps1'
        $dayState = if (Test-Path -LiteralPath $dayFile) {
            [IO.File]::ReadAllText($dayFile) | ConvertFrom-Json
        }
        $followId = if ($dayState -and $dayState.stage -in @('morning_ready','morning_requested')) { $dayState.jobId }
        if (!$followId -and (!$dayState -or $dayState.stage -eq 'close')) {
            foreach ($file in (Get-ChildItem -LiteralPath $arguments.StateDirectory -Filter '*.sent.json' -File |
                Where-Object { $_.LastWriteTimeUtc -ge ([datetimeoffset]::UtcNow.ToOffset([timespan]::FromHours(7)).Date.AddHours(-7)) } |
                Sort-Object LastWriteTimeUtc -Descending)) {
                $saved = [IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json
                if ($saved.body.branchCode -ceq '001' -and $saved.body.businessDate -ceq $day -and
                    $saved.body.phase -ceq 'apply' -and $saved.body.receipt.status -ceq 'completed') {
                    $followId = $saved.jobId
                    break
                }
            }
        }
        if ($followId) { & $nightly -FollowCompletedJob ([guid]$followId) }
    }
} catch {
    $status.status = 'error'
    $status.reason = $_.Exception.GetBaseException().Message
    Save-RelayJson $statusFile $status
    throw
} finally {
    Remove-Item Env:\STORE_CLOSE_001_RECEIVER_KEY -ErrorAction SilentlyContinue
}

