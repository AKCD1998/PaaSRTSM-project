[CmdletBinding()]
param(
    [Parameter(Mandatory)][datetime]$BusinessDate,
    [string]$Operator = $env:STORE_CLOSE_005_ADA_OPERATOR,
    [string]$ExpectedSqlSha256 = $env:STORE_CLOSE_005_ADA_SQL_SHA256,
    [string]$FixtureDirectory
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'StoreCloseParitySql.psm1') -ErrorAction Stop
if ($Operator -cnotmatch '^[A-Za-z0-9_.-]{1,20}$') { throw 'Configure the verified Ada operator code.' }
if ($ExpectedSqlSha256 -notmatch '^[A-Fa-f0-9]{64}$') { throw 'Configure the reviewed Ada SQL hash.' }
$sqlFile = Join-Path $PSScriptRoot 'Close-Store005-ObservedSales.sql'
$bytes = [IO.File]::ReadAllBytes($sqlFile)
$sha256 = [Security.Cryptography.SHA256]::Create()
try { $observedHash = [BitConverter]::ToString($sha256.ComputeHash($bytes)).Replace('-','') }
finally { $sha256.Dispose() }
if ($observedHash -ine $ExpectedSqlSha256) { throw 'Ada SQL hash changed.' }
$approvedSql = Add-StoreCloseBillScope ([Text.UTF8Encoding]::new($false, $true).GetString($bytes))

if ($FixtureDirectory) {
    $folder = (Resolve-Path -LiteralPath $FixtureDirectory).Path
    $temporary = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\')
    if ((Split-Path -Parent $folder) -ine $temporary -or
        (Split-Path -Leaf $folder) -cnotmatch '^sc-ada-close005-verify-[a-f0-9]{32}$') {
        throw 'The verification directory must be the isolated 005 fixture.'
    }
    $instance = '(localdb)\SCStoreClose005Verify'
    $database = 'AdaAccClose005Verify'
} else {
    if ([Environment]::MachineName -ine 'POSSRV') { throw 'Use this adapter on POSSRV only.' }
    $folder = Get-StoreCloseBackupFolder '005'
    $instance = 'lpc:.\SQLEXPRESS'
    $database = 'AdaAcc'
}

$builder = [Data.SqlClient.SqlConnectionStringBuilder]::new()
$builder['Data Source'] = $instance
$builder['Initial Catalog'] = $database
$builder['Integrated Security'] = $true
$builder['Pooling'] = $false
$builder['Connect Timeout'] = 8
$builder['Application Name'] = 'SC Ada Store Close 005'
$connection = [Data.SqlClient.SqlConnection]::new($builder.ConnectionString)
try {
    $connection.Open()
    $command = $connection.CreateCommand()
    $command.CommandTimeout = 360
    $command.CommandText = @'
SELECT DB_NAME() AS DatabaseName, CONVERT(nvarchar(128),SERVERPROPERTY('ServerName')) AS ServerName,
       ISNULL(CONVERT(int,SERVERPROPERTY('IsLocalDB')),0) AS LocalDb,
       GETDATE() AS SqlTime, FILE_NAME(1) AS PrimaryLogicalName,
       (SELECT physical_name FROM sys.database_files WHERE file_id=1) AS PrimaryPath;
'@
    $target = New-Object Data.DataTable
    $target.Load($command.ExecuteReader())
    $row = $target.Rows[0]
    if ($row.DatabaseName -cne $database -or
        ($FixtureDirectory -and ($row.LocalDb -ne 1 -or (Split-Path -Parent $row.PrimaryPath) -ine $folder)) -or
        (!$FixtureDirectory -and ($row.LocalDb -ne 0 -or $row.ServerName -ine 'POSSRV\SQLEXPRESS'))) {
        throw 'Unexpected Ada SQL database or verification copy.'
    }
    $now = [datetime]$row.SqlTime
    if (!$FixtureDirectory -and $BusinessDate.Date -ne $now.Date) { throw 'Business date changed on Ada SQL Server.' }

    $backupCapacity = Get-StoreCloseBackupCapacity -Connection $connection -Folder $folder
    if (!$backupCapacity.ready) {
        return @{ status='blocked'; reason='backup_space_insufficient'; backupCapacity=$backupCapacity }
    }

    $nonce = [guid]::NewGuid().ToString('N').Substring(0, 15)
    $workName = 'CL005' + $nonce # Native Ada also stores this key in varchar(20).
    $backupPath = Join-Path $folder ('AdaClose005-{0}-{1}.bak' -f $BusinessDate.ToString('yyyyMMdd'),$nonce)
    try {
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
    } catch {
        # This adapter has not entered the posting SQL yet. The same job may be rechecked.
        return @{ status='blocked'; reason='backup_failed_before_posting'; backupCapacity=$backupCapacity }
    }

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
