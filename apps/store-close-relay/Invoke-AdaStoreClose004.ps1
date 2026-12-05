[CmdletBinding()]
param(
    [Parameter(Mandatory)][datetime]$BusinessDate,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_.-]{1,20}$')][string]$Operator,
    [ValidateSet('001','004')][string]$Branch = '004',
    [switch]$RequireClosedShifts
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'StoreCloseParitySql.psm1') -ErrorAction Stop
$machine = if ($Branch -eq '001') { 'SC_001' } else { 'SERVER004' }
if ([Environment]::MachineName -ine $machine) { throw "Use this adapter on $machine only." }
if ($Branch -eq '001' -and !$RequireClosedShifts) { throw 'Branch 001 requires all shifts to be closed.' }
Import-Module (Join-Path $PSScriptRoot 'StoreClose004Preview.psm1') -ErrorAction Stop
$approvedSql = Get-StoreClose004ProcessorSql (Join-Path $PSScriptRoot 'Close-Store005-ObservedSales.sql') -Branch $Branch
if ($RequireClosedShifts) {
    Import-Module (Join-Path $PSScriptRoot 'StoreCloseShiftGuard.psm1') -ErrorAction Stop
    $approvedSql = Add-StoreCloseShiftGuard $approvedSql
}
$folder = (Resolve-Path -LiteralPath 'D:\X-Database\Tawin\BackUp_DB').Path
$database = 'AdaAcc'
$connection = [Data.SqlClient.SqlConnection]::new(
    'Data Source=lpc:.\SQLEXPRESS;Initial Catalog=AdaAcc;Integrated Security=SSPI;Pooling=False;Connect Timeout=8;Application Name=SC Ada Store Close ' + $Branch
)
try {
    $connection.Open()
    $command = $connection.CreateCommand()
    # A timed-out statement is reconciled under the same lease, never retried as Apply.
    $command.CommandTimeout = 360
    $command.CommandText = @'
SELECT DB_NAME() AS DatabaseName, CONVERT(nvarchar(128), SERVERPROPERTY('ServerName')) AS ServerName,
       GETDATE() AS SqlTime,
       (SELECT COUNT(*) FROM dbo.TCNMComp WHERE FTBchCode=@Branch) AS BranchMatches,
       (SELECT COUNT(*) FROM dbo.TCNMWaHouse WHERE FTWahCode='001' AND LTRIM(RTRIM(FTWahName))='Retail') AS WarehouseMatches;
'@
    $command.Parameters.Add('@Branch', [Data.SqlDbType]::VarChar,3).Value = $Branch
    $target = [Data.DataTable]::new()
    $target.Load($command.ExecuteReader())
    $row = $target.Rows[0]
    if ($row.DatabaseName -cne $database -or $row.ServerName -ine "$machine\SQLEXPRESS" -or
        $row.BranchMatches -ne 1 -or $row.WarehouseMatches -ne 1) {
        throw "Unexpected Ada branch $Branch or warehouse 001."
    }
    if ($BusinessDate.Date -ne ([datetime]$row.SqlTime).Date) { throw 'Business date changed on Ada SQL Server.' }

    if ($Branch -eq '001') {
        Assert-StoreClose001Layout $connection
        $command.CommandText = @'
SET LOCK_TIMEOUT 2000;
SELECT CASE WHEN EXISTS (SELECT 1 FROM dbo.TPSTLogIn WHERE FTLogStatus='1' AND ISNULL(FTPosCode,'')<>'')
                  OR EXISTS (SELECT 1 FROM dbo.TPSTLogInSub WHERE FTLogStatus='1' AND ISNULL(FTPosCode,'')<>'')
            THEN 1 ELSE 0 END;
'@
        if ([int]$command.ExecuteScalar() -ne 0) {
            return @{ status = 'blocked'; reason = 'shifts_open' }
        }
    }
    $nonce = [guid]::NewGuid().ToString('N').Substring(0, 15)
    $workName = 'CL' + $Branch + $nonce # Native Ada also stores this key in varchar(20).
    $backupPath = Join-Path $folder ('AdaClose{0}-{1}-{2}.bak' -f $Branch,$BusinessDate.ToString('yyyyMMdd'),$nonce)
    $command.CommandText = "BACKUP DATABASE [$database] TO DISK=@disk WITH COPY_ONLY, CHECKSUM"
    $command.Parameters.Add('@disk', [Data.SqlDbType]::NVarChar, 4000).Value = $backupPath
    [void]$command.ExecuteNonQuery()
    $command.CommandText = 'RESTORE VERIFYONLY FROM DISK=@disk WITH CHECKSUM'
    [void]$command.ExecuteNonQuery()
    $command.CommandText = @'
SELECT TOP 1 b.backup_set_id
FROM msdb.dbo.backupset b JOIN msdb.dbo.backupmediafamily m ON m.media_set_id=b.media_set_id
WHERE b.database_name=DB_NAME() AND m.physical_device_name=@disk AND b.type='D'
  AND b.backup_finish_date IS NOT NULL AND b.has_backup_checksums=1
ORDER BY b.backup_set_id DESC;
'@
    $backupId = $command.ExecuteScalar()
    if ($backupId -isnot [int] -or $backupId -le 0) { throw 'Verified backup metadata was not found.' }

    $command.Parameters.Clear()
    $command.CommandText = $approvedSql
    $command.Parameters.Add('@Day', [Data.SqlDbType]::DateTime).Value = $BusinessDate.Date
    $command.Parameters.Add('@WorkName', [Data.SqlDbType]::VarChar, 50).Value = $workName
    $command.Parameters.Add('@Operator', [Data.SqlDbType]::VarChar, 100).Value = $Operator
    $reader = $command.ExecuteReader()
    $results = @()
    $postedDocuments = @()
    try {
        do {
            if ($reader.FieldCount -gt 0 -and $reader.GetName(0) -ceq 'PostedDocument') {
                $postedDocuments = @(Read-StoreClosePostedDocuments $reader)
                continue
            }
            while ($reader.Read()) {
                if ($reader.GetName(0) -cne 'BillCount') { continue }
                $results += [pscustomobject]@{
                    Bills = [int]$reader['BillCount']; Cards = [int]$reader['CardCount']
                    WarehouseCodes = [int]$reader['WarehouseCodes']
                    SkippedRegisterBills = [int]$reader['SkippedRegisterBills']
                }
            }
        } while ($reader.NextResult())
    } finally { $reader.Dispose() }
    if ($results.Count -ne 1 -or $results[0].SkippedRegisterBills -lt 0) { throw 'Missing verified Ada results.' }
    $counts = $results[0]
    if ($counts.Bills -eq 0 -and $counts.Cards -eq 0 -and $counts.WarehouseCodes -eq 0) {
        return @{ backupSetId = [int]$backupId; evidence = @{ noEligibleBills=$true; backup=$true }; counts = $counts; postedDocuments = @() }
    }
    if ($postedDocuments.Count -ne $counts.Bills) { throw 'Document receipt differs from Ada readback.' }
    if ($counts.Bills -le 0 -or $counts.Cards -le 0 -or $counts.WarehouseCodes -le 0) {
        throw 'Inconsistent Ada posting totals.'
    }

    return @{
        backupSetId = [int]$backupId
        evidence = @{ warehouse=$true; stockCard=$true; saleStatus=$true; receiptSummary=$true; backup=$true }
        counts = $counts
        postedDocuments = $postedDocuments
    }
} finally { $connection.Dispose() }
