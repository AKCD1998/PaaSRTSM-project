[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [switch]$EnableApply,
    [string]$ProcessorScript,
    [string]$ProcessorSha256,
    [string]$StateDirectory = (Join-Path $PSScriptRoot 'state')
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'StoreCloseParitySql.psm1') -ErrorAction Stop
if ([Environment]::MachineName -ine 'POSSRV') { throw 'Requires the verified POSSRV branch 005 host.' }
$dedicatedKey = [string]$env:STORE_CLOSE_005_RECEIVER_KEY
$queueKey = if ($dedicatedKey) { $dedicatedKey } else { [string]$env:STOCK_COUNT_005_JOB_RECEIVER_KEY }
if (!$CheckOnly -and $queueKey.Length -lt 32) { throw 'Store-close receiver key is missing.' }
if ($EnableApply -and $dedicatedKey.Length -lt 32) { throw 'Apply requires the dedicated store-close key.' }
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Import-Module (Join-Path $PSScriptRoot 'StoreClose005.psm1') -ErrorAction Stop

function Test-ProcessorConfigured {
    if (!$EnableApply -or $ProcessorScript -cnotmatch '^[A-Za-z]:\\.+\.ps1$' -or
        $ProcessorSha256 -notmatch '^[0-9a-f]{64}$' -or
        !(Test-Path -LiteralPath $ProcessorScript -PathType Leaf)) { return $false }
    return (Get-FileHash -LiteralPath $ProcessorScript -Algorithm SHA256).Hash -ieq $ProcessorSha256
}

function Get-AdaConnection {
    $connection = [Data.SqlClient.SqlConnection]::new(
        'Data Source=lpc:.\SQLEXPRESS;Initial Catalog=AdaAcc;Integrated Security=SSPI;Pooling=False;Connect Timeout=5;Application Name=SC Store Close 005 Relay'
    )
    try {
        $connection.Open()
        $command = $connection.CreateCommand()
        $command.CommandText = "SELECT CONVERT(nvarchar(128), SERVERPROPERTY('ServerName')) + '/' + DB_NAME()"
        if ($command.ExecuteScalar() -ine 'POSSRV\SQLEXPRESS/AdaAcc') { throw 'Unexpected SQL instance or database.' }
        return $connection
    } catch {
        $connection.Dispose()
        throw
    }
}

function Get-AdaPreview([datetime]$BusinessDate) {
    $connection = Get-AdaConnection
    try {
        $command = $connection.CreateCommand()
        $query = @'
SET NOCOUNT ON;
SET LOCK_TIMEOUT 2000;
DECLARE @branch varchar(3); SET @branch='005';
WITH registerBills AS (
    SELECT FTBchCode,FDShdDocDate,FTPosCode,FTLogCode,FTShdDocNo,FTShdDocType,FTShdStaPaid,FTShdStaDoc FROM dbo.TSHD001
    UNION ALL
    SELECT FTBchCode,FDShdDocDate,FTPosCode,FTLogCode,FTShdDocNo,FTShdDocType,FTShdStaPaid,FTShdStaDoc FROM dbo.TSHD002
), pendingUploads AS (
    SELECT h.FTPosCode,h.FTLogCode FROM registerBills h
    WHERE h.FTBchCode='005' AND h.FDShdDocDate>=@Day AND h.FDShdDocDate<DATEADD(day,1,@Day)
      AND h.FTShdStaPaid='3' AND h.FTShdStaDoc='1'
      AND NOT EXISTS (SELECT 1 FROM dbo.TPSTSalHD m
        WHERE m.FTBchCode=h.FTBchCode AND m.FTShdDocNo=h.FTShdDocNo AND m.FTShdDocType=h.FTShdDocType)
)
SELECT COUNT(*) AS ActiveDocuments,
       COUNT(CASE WHEN FTShdStaPrcStk='1' THEN 1 END) AS MarkedDocuments,
       (SELECT COUNT(*) FROM dbo.TPSTSalHD_B
        WHERE FTBchCode='005' AND FDShdDocDate>=@Day AND FDShdDocDate<DATEADD(day,1,@Day)) AS BufferedDocuments,
       (SELECT COUNT(*) FROM pendingUploads) AS RegisterBillsAwaitingUpload,
       (SELECT COUNT(*) FROM pendingUploads h
        WHERE NOT EXISTS (SELECT 1 FROM dbo.TPSTLogInSub l
          WHERE l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
            AND l.FTLogStatus='2' AND l.FTLogStaPrc='1')) AS RegisterBillsNotReady,
       (SELECT COUNT(*) FROM pendingUploads h
        WHERE EXISTS (SELECT 1 FROM dbo.TPSTLogInSub l
          WHERE l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
            AND l.FTLogStatus='1' AND l.FTLogStaPrc='1')
        AND NOT EXISTS (SELECT 1 FROM dbo.TPSTLogInSub l
          WHERE l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
            AND l.FTLogStatus='2' AND l.FTLogStaPrc='1')) AS RegisterBillsOpenShift
FROM dbo.TPSTSalHD
WHERE FTBchCode='005' AND FTShdDocType IN ('1','9') AND FTShdStaDoc='1'
  AND FDShdDocDate>=@Day AND FDShdDocDate<DATEADD(day,1,@Day);

/* BILL SCOPE */
SELECT DISTINCT DocNo,DocType,Reason FROM #RelayAssessment ORDER BY DocNo,DocType;
'@
        $command.CommandText = Add-StoreCloseBillScope $query
        $command.Parameters.Add('@Day', [Data.SqlDbType]::DateTime).Value = $BusinessDate.Date
        $reader = $command.ExecuteReader()
        try {
            if (!$reader.Read()) { throw 'No Ada preview data returned.' }
            $active = [int]$reader['ActiveDocuments']
            $marked = [int]$reader['MarkedDocuments']
            $receipt = @{
                status = 'previewed'; processorConfigured = (Test-ProcessorConfigured)
                activeDocuments = $active; markedDocuments = $marked
                unmarkedDocuments = $active - $marked; bufferedDocuments = [int]$reader['BufferedDocuments']
                registerBillsAwaitingUpload = [int]$reader['RegisterBillsAwaitingUpload']
                registerBillsNotReady = [int]$reader['RegisterBillsNotReady']
                registerBillsOpenShift = [int]$reader['RegisterBillsOpenShift']
            }
            if (!$reader.NextResult()) { throw 'Ada bill assessment did not return a document list.' }
            $details = [Data.DataTable]::new()
            $details.Load($reader)
            $receipt.billScope = Read-StoreCloseBillScope $details.Rows
        } finally { $reader.Dispose() }
        $receipt.backupCapacity = Get-StoreCloseBackupCapacity -Connection $connection -Folder (Get-StoreCloseBackupFolder '005')
        return $receipt
    } finally { $connection.Dispose() }
}

function Invoke-VerifiedAdaProcessor([datetime]$BusinessDate) {
    if (!(Test-ProcessorConfigured)) { return @{ status = 'blocked'; reason = 'processor_unverified' } }
    $preview = Get-AdaPreview $BusinessDate
    if (!$preview.backupCapacity.ready) {
        return @{ status = 'blocked'; reason = 'backup_space_insufficient'; backupCapacity = $preview.backupCapacity }
    }
    if ($preview.registerBillsNotReady -ne $preview.registerBillsOpenShift -or $preview.bufferedDocuments -gt 0) {
        return @{ status = 'blocked'; reason = 'register_uploads_not_ready' }
    }

    if ($preview.billScope.review.Count) {
        return @{ status = 'blocked'; reason = 'documents_need_review'; billScope = $preview.billScope }
    }

    $connection = Get-AdaConnection
    try {
        $startCommand = $connection.CreateCommand()
        $startCommand.CommandText = 'SELECT GETDATE()'
        $started = [datetime]$startCommand.ExecuteScalar()
        if ($BusinessDate.Date -ne $started.Date) {
            return @{ status = 'blocked'; reason = 'business_date_changed' }
        }

        # The locally installed adapter owns the verified Ada steps and their
        # before/after reconciliation. Queue data cannot select an executable.
        $results = @(& $ProcessorScript -BusinessDate $BusinessDate)
        if ($results.Count -ne 1) { return @{ status = 'needs_review'; reason = 'processor_evidence_incomplete' } }
        $result = $results[0]
        if ($result -is [Collections.IDictionary] -and $result.Contains('status') -and $result.status -eq 'blocked') {
            return $result
        }
        if ($null -eq $result -or $result.backupSetId -isnot [int] -or $result.backupSetId -le 0 -or
            !($result.evidence -is [Collections.IDictionary]) -or $null -eq $result.counts -or
            $result.counts.SkippedRegisterBills -isnot [int] -or $result.counts.SkippedRegisterBills -lt 0) {
            return @{ status = 'needs_review'; reason = 'processor_evidence_incomplete' }
        }
        $noWork = $result.counts.Bills -eq 0
        $required = if ($noWork) { @('noEligibleBills', 'backup') } else {
            @('warehouse', 'stockCard', 'saleStatus', 'receiptSummary', 'backup')
        }
        if (@($required | Where-Object { $result.evidence[$_] -isnot [bool] -or !$result.evidence[$_] }).Count) {
            return @{ status = 'needs_review'; reason = 'processor_evidence_incomplete' }
        }

        # Independently check the receipt-summary completion and the full
        # AdaAcc backup observed on this SQL instance after this run started.
        $check = $connection.CreateCommand()
        $check.CommandText = @'
SET LOCK_TIMEOUT 2000;
SELECT MAX(backup_set_id) FROM msdb.dbo.backupset
WHERE database_name=N'AdaAcc' AND type='D'
  AND backup_set_id=@BackupSetId
  AND backup_start_date>=DATEADD(millisecond, -DATEPART(millisecond, @Started), @Started)
  AND backup_finish_date IS NOT NULL
  AND (@NoWork=1 OR EXISTS (SELECT 1 FROM dbo.TSysLog WHERE FTSlgCode='PRC'
       AND FDDateIns>=CONVERT(char(8), @Started, 112)
       AND FDDateIns<DATEADD(day, 1, CONVERT(char(8), @Started, 112))
       AND FTTimeIns>=CONVERT(char(8), @Started, 108)
       AND FTSlgOld=@Summary AND FTSlgNew LIKE N'Processing completed.%'));
'@
        $check.Parameters.Add('@Started', [Data.SqlDbType]::DateTime).Value = $started
        $check.Parameters.Add('@BackupSetId', [Data.SqlDbType]::Int).Value = $result.backupSetId
        $check.Parameters.Add('@Summary', [Data.SqlDbType]::NVarChar, 120).Value = 'รวมยอด ใบเสร็จอย่างย่อ'
        $check.Parameters.Add('@NoWork', [Data.SqlDbType]::Bit).Value = $noWork
        $backupId = $check.ExecuteScalar()
        if ($backupId -is [DBNull] -or !$backupId) {
            return @{ status='needs_review'; reason='sql_readback_incomplete' }
        }
        $operation = if ($noWork) { 'no_eligible_bills' } else { $true }
        return @{
            status = 'completed'; backupSetId = [int]$backupId
            operations = @{ salesStock = $operation; receiptSummary = $operation; backup = $true }
            evidence = $result.evidence
            counts = @{ bills = $result.counts.Bills; cardRows = $result.counts.Cards; warehouseSkus = $result.counts.WarehouseCodes }
            registerBillsSkipped = $result.counts.SkippedRegisterBills
            postedDocuments = $result.postedDocuments
        }
    } finally { $connection.Dispose() }
}

if ($CheckOnly) {
    Get-AdaPreview (Get-Date).Date | ConvertTo-Json -Depth 6 -Compress
    return
}

$queueBase = 'https://paasrtsm-project.onrender.com/api/store-close-jobs'
$sendRequest = {
    param($Method, $Path, $Data)
    $response = Invoke-WebRequest -UseBasicParsing -MaximumRedirection 0 -TimeoutSec 15 -Method $Method `
        -Uri ($queueBase + $Path) -Headers @{ 'X-Store-Close-Key' = $queueKey } `
        -ContentType 'application/json; charset=utf-8' `
        -Body ([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Data -Depth 7 -Compress)))
    if ([int]$response.StatusCode -eq 204) { return $null }
    return $response.Content | ConvertFrom-Json
}

function Send-SavedReceipt([string]$JobId, $Body, [string]$PendingPath) {
    try {
        $sent = & $sendRequest 'POST' "/$JobId/complete" $Body
    } catch {
        $response = $_.Exception.Response
        if ($Body.phase -cne 'preview' -or $null -eq $response -or [int]$response.StatusCode -ne 409) { throw }
        $sent = [pscustomobject]@{ jobId = $JobId; status = 'preview_lease_expired' }
    }
    Move-Item -LiteralPath $PendingPath -Destination ($PendingPath -replace '\.pending\.json$', '.sent.json')
    return $sent
}

$mutex = [Threading.Mutex]::new($false, 'Global\SCStoreClose005Relay')
$acquired = $false
try {
    try { $acquired = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { [pscustomobject]@{ status = 'busy' } | ConvertTo-Json -Compress; return }
    [void][IO.Directory]::CreateDirectory($StateDirectory)
    $utf8 = [Text.UTF8Encoding]::new($false)
    foreach ($file in Get-ChildItem -LiteralPath $StateDirectory -Filter '*.pending.json' -File | Sort-Object Name) {
        $saved = [IO.File]::ReadAllText($file.FullName, $utf8) | ConvertFrom-Json
        if ($file.BaseName -ne "$($saved.jobId).$($saved.body.leaseId).pending" -or
            $saved.jobId -notmatch '^[0-9a-f-]{36}$') { throw 'Invalid local receipt filename.' }
        Send-SavedReceipt $saved.jobId $saved.body $file.FullName | ConvertTo-Json -Depth 8 -Compress
    }
    $deliver = {
        param($JobId, $Body)
        $pending = Join-Path $StateDirectory "$JobId.$($Body.leaseId).pending.json"
        $temporary = "$pending.tmp"
        $json = ConvertTo-Json -InputObject @{ jobId = $JobId; body = $Body } -Depth 8 -Compress
        [IO.File]::WriteAllText($temporary, $json, $utf8)
        Move-Item -LiteralPath $temporary -Destination $pending
        Send-SavedReceipt $JobId $Body $pending
    }
    Invoke-StoreClose005Poll -SendRequest $sendRequest -ReadPreview { param($day) Get-AdaPreview $day } `
        -RunProcessor { param($day) Invoke-VerifiedAdaProcessor $day } -DeliverReceipt $deliver `
        -AllowApply:(Test-ProcessorConfigured) | ConvertTo-Json -Depth 8 -Compress
} finally {
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
