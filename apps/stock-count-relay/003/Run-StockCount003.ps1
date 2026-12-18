
[CmdletBinding()]
param(
    [ValidateSet('Preflight','Install','Capture','Poll')][string]$Mode = 'Poll',
    [string]$SyncRunId,
    [string]$AdaOperator = 'dao1'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$api = 'https://paasrtsm-project.onrender.com'
$jobsRoute = "$api/api/stock-count-jobs-003"
$morningTask = 'AdaPOS Sync (Branch 003) - Morning'
$morningLogs = 'C:\Users\Administrator\Desktop\RxAuu\SC-StockDay-Ordering\apps\adapos-sync\logs'
$utf8 = [Text.UTF8Encoding]::new($false)
$state = Join-Path $PSScriptRoot 'state'
if ($env:COMPUTERNAME -cne 'POSSRV') { throw 'Run only on POSSRV.' }
[void][IO.Directory]::CreateDirectory($state)

function Save-Json([string]$Path, $Data) {
    $temporary = $Path + '.tmp'
    [IO.File]::WriteAllText($temporary, ($Data | ConvertTo-Json -Depth 15 -Compress), $utf8)
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, [NullString]::Value) }
    else { [IO.File]::Move($temporary, $Path) }
}

function Open-003Sql {
    $connection = [Data.SqlClient.SqlConnection]::new(
        'Data Source=lpc:.\SQLEXPRESS;Initial Catalog=AdaAcc;Integrated Security=SSPI;Pooling=False;Connect Timeout=8;Application Name=SCStockCount003')
    try {
        $connection.Open()
        $command = $connection.CreateCommand()
        $command.CommandText = @'
SELECT CASE WHEN DB_NAME()='AdaAcc' AND @@TRANCOUNT=0
  AND UPPER(CONVERT(varchar(128), SERVERPROPERTY('ServerName')))='POSSRV\SQLEXPRESS'
  AND EXISTS (SELECT 1 FROM dbo.TCNMComp WHERE FTCmpCode='001' AND FTBchCode='003')
  AND EXISTS (SELECT 1 FROM dbo.TCNMWaHouse WHERE FTWahCode='001' AND RTRIM(FTWahName)='Retail')
  THEN 1 ELSE 0 END
'@
        if ($command.ExecuteScalar() -ne 1) { throw 'SQL identity does not match 003/001 Retail.' }
        return $connection
    } catch { $connection.Dispose(); throw }
}

function Find-MorningRun([datetime]$After, [string]$RequestedId) {
    $files = @(Get-ChildItem -LiteralPath $morningLogs -Filter 'sync-*.log' -File |
        Where-Object LastWriteTime -ge $After | Sort-Object LastWriteTime -Descending)
    foreach ($file in $files) {
        $log = @([IO.File]::ReadAllLines($file.FullName))
        $applied = @($log | Select-String 'CP4: RESULT=APPLIED runId=([1-9][0-9]{0,17}) dataset=branch_stock records=([0-9]+)' |
            Select-Object -Last 1)
        if ($applied.Count -eq 1 -and ($log -match '\] Sync succeeded\.$')) {
            $id = $applied[0].Matches[0].Groups[1].Value
            if (!$RequestedId -or $RequestedId -ceq $id) { return $id }
        }
    }
}

function Invoke-Morning([string]$Reuse) {
    if ($Reuse) {
        if ($Reuse -notmatch '^[1-9][0-9]{0,17}$' -or !(Find-MorningRun ([datetime]::Today) $Reuse)) {
            throw 'Requested Morning sync has no successful APPLIED log today.'
        }
        return $Reuse
    }
    $scheduler = New-Object -ComObject 'Schedule.Service'
    $scheduler.Connect()
    $folder = $scheduler.GetFolder('\')
    $task = $folder.GetTask($morningTask)
    if (!$task.Enabled -or $task.State -ne 3) { throw 'Morning Sync is running or disabled.' }
    $start = [datetime]::Now
    [void]$task.Run($null)
    do {
        Start-Sleep -Seconds 4
        $task = $folder.GetTask($morningTask)
        if ($task.State -eq 3 -and $task.LastRunTime -ge $start.AddSeconds(-2)) {
            if ($task.LastTaskResult -ne 0) { throw "Morning Sync failed with result $($task.LastTaskResult)." }
            $id = Find-MorningRun $start ''
            if ($id) { return $id }
        }
    } while ([datetime]::Now -lt $start.AddMinutes(7))
    throw 'Morning Sync produced no fresh successful APPLIED log in seven minutes.'
}

function Get-ApprovedSubtypes {
    $index = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    $path = Join-Path $PSScriptRoot 'approved-subtypes.json'
    if ([IO.File]::Exists($path)) {
        foreach ($reference in ([IO.File]::ReadAllText($path) | ConvertFrom-Json)) {
            $key = $reference.sku + '|' + $reference.barcode
            $index.Add($key, $reference)
        }
    }
    return ,$index
}

function Read-StockCard([string]$RunId) {
    $connection = Open-003Sql
    try {
        $command = $connection.CreateCommand()
        $command.CommandTimeout = 50
        $command.CommandText = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Read-StockCard003.sql'))
        $command.Parameters.Add('@branch', [Data.SqlDbType]::VarChar, 3).Value = '003'
        $command.Parameters.Add('@warehouse', [Data.SqlDbType]::VarChar, 3).Value = '001'
        $command.Parameters.Add('@periodStart', [Data.SqlDbType]::DateTime).Value = [datetime]::new(2026,12,1)
        $command.Parameters.Add('@periodEnd', [Data.SqlDbType]::DateTime).Value = [datetime]::new(2027,1,1)
        $approvedSubtypes = Get-ApprovedSubtypes
        $reader = $command.ExecuteReader()
        $items = [Collections.Generic.List[object]]::new()
        $stamp = $null
        try {
            while ($reader.Read()) {
                if (!$stamp) {
                    $stamp = [DateTimeOffset]::Parse($reader.GetString(0)).UtcDateTime.ToString('yyyy-MM-ddTHH:mm:ss.fffZ', [Globalization.CultureInfo]::InvariantCulture)
                }
                if ($reader.IsDBNull(1)) { continue }
                $item = [ordered]@{}
                foreach ($column in 2..8) {
                    $item[$reader.GetName($column)] = if ($reader.IsDBNull($column)) { $null } else { $reader.GetString($column) }
                }
                $qty = if ($reader.IsDBNull(9)) { $null } else { $reader.GetString(9) -replace '(\.\d*?[1-9])0+$','$1' -replace '\.0+$','' }
                $unknown = [long]$reader.GetValue(10)
                if ($qty -and $qty -notmatch '^-?(0|[1-9][0-9]{0,15})(\.[0-9]{1,8})?$') { $qty = $null; $unknown++ }
                $referenceKey = $item.productCode + '|' + $item.barcode
                if (!$item.subtype -and $approvedSubtypes.ContainsKey($referenceKey)) {
                    $reference = $approvedSubtypes[$referenceKey]
                    if ($reference.category -ceq $item.category) { $item.subtype = $reference.subtype }
                }
                $item.quantity = $qty
                $item.unknownMovementCount = $unknown
                $items.Add($item)
            }
        } finally { $reader.Dispose() }
        if (!$stamp -or !$items.Count) { throw 'Stock Card returned no data.' }
        return [ordered]@{
            syncRunId=$RunId; branchCode='003'; warehouseCode='001'; countMonth='2026-12'
            source='ada_stock_card'; machine='POSSRV'; instance='SQLEXPRESS'; database='AdaAcc'
            capturedAt=$stamp; sourceRowCount=$items.Count; rows=$items.ToArray()
        }
    } finally { $connection.Dispose() }
}

function Get-SnapshotFile([string]$RunId) {
    $path = Join-Path $state ("snapshot-$RunId.json")
    if (![IO.File]::Exists($path)) { Save-Json $path (Read-StockCard $RunId) }
    return $path
}

function Check-Writer {
    $conn = Open-003Sql
    try {
        $cmd = $conn.CreateCommand()
        if ($Mode -eq 'Install') {
            $cmd.CommandText = "SELECT OBJECT_DEFINITION(OBJECT_ID(N'dbo.SCStockcount003_WriteDrafts',N'P'))"
            $existing = $cmd.ExecuteScalar()
            $definition = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Install-StockCount003Writer.sql'))
            if ($null -eq $existing -or $existing -is [DBNull]) {
                $cmd.CommandText = $definition
                [void]$cmd.ExecuteNonQuery()
            } else {
                $anchor = 'PROCEDURE dbo.SCStockcount003_WriteDrafts'
                $offset = $definition.IndexOf($anchor, [StringComparison]::Ordinal)
                $currentOffset = $existing.IndexOf($anchor, [StringComparison]::Ordinal)
                if ($offset -lt 0 -or $currentOffset -lt 0 -or
                    $existing.Substring($currentOffset).Trim().Replace([string][char]13,'') -cne $definition.Substring($offset).Trim().Replace([string][char]13,'')) {
                    throw 'An unrelated 003 writer already exists.'
                }
            }
        }
        $cmd.CommandText = @'
SELECT SUSER_SNAME() AS WindowsLogin,
  CASE WHEN OBJECT_ID(N'dbo.SCStockcount003_WriteDrafts', N'P') IS NULL THEN 0 ELSE 1 END AS WriterInstalled,
  (SELECT COUNT(*) FROM dbo.TSysUser WHERE FTUsrCode=@operator) AS OperatorExists,
  (SELECT COUNT(*) FROM dbo.TCNTPdtChkHD WHERE FTBchCode='003' AND FTWahCode='001'
     AND FTIuhDocType='1' AND FTDptCode='001' AND FNIuhStaDocAct=1 AND FTIuhAdjType IS NULL) AS HistoricalDraftShape,
  (SELECT COUNT(*) FROM dbo.TSysAuto WHERE FTSatTblName='TCNTPdtChkHD'
     AND FTSatFedCode='FTIuhDocNo' AND FTSatStaDocType='1' AND FTSatDefFmtAll='IUBCHYY-######') AS NumberFormat,
  (SELECT COUNT(*) FROM dbo.TCNMComp WHERE FTCmpCode='001' AND FTBchCode='003' AND FCCmpVatAmt=7) AS CompanyVatOK
'@
        $cmd.Parameters.Add('@operator', [Data.SqlDbType]::VarChar, 20).Value = $AdaOperator
        $data = $cmd.ExecuteReader()
        try {
            [void]$data.Read()
            $outputs = [ordered]@{ sqlServer='POSSRV\SQLEXPRESS'; database='AdaAcc'; warehouse='001 Retail' }
            for ($i=0; $i -lt $data.FieldCount; $i++) { $outputs[$data.GetName($i)] = $data.GetValue($i) }
        } finally { $data.Dispose() }
        Save-Json (Join-Path $state "$Mode.json") $outputs
    } finally { $conn.Dispose() }
}

function Read-LocalKeys {
    $encrypted = Join-Path $PSScriptRoot 'keys.dpapi'
    $seed = Join-Path $PSScriptRoot 'keys.seed'
    if ([IO.File]::Exists($seed)) {
        $incoming = [IO.File]::ReadAllText($seed) | ConvertFrom-Json
        if ($incoming.receiver -notmatch '^[a-f0-9]{64}$' -or $incoming.upload -notmatch '^[a-f0-9]{64}$' -or
            $incoming.receiver -ceq $incoming.upload) { throw 'Invalid independent 003 machine credentials.' }
        $cipher = @{}
        foreach ($role in 'receiver','upload') {
            $cipher[$role] = ConvertFrom-SecureString (ConvertTo-SecureString $incoming.$role -AsPlainText -Force)
        }
        Save-Json $encrypted $cipher
        [IO.File]::Delete($seed)
    }
    $keys = [IO.File]::ReadAllText($encrypted) | ConvertFrom-Json
    $output = @{}
    foreach ($role in 'receiver','upload') {
        $output[$role] = [Net.NetworkCredential]::new('', (ConvertTo-SecureString $keys.$role)).Password
    }
    return $output
}

function Flush-Receipt([string]$Path, [hashtable]$Headers) {
    $body = [IO.File]::ReadAllText($Path)
    $id = ($body | ConvertFrom-Json).receipt.jobId
    try {
        $null = Invoke-RestMethod -Uri "$jobsRoute/$id/complete" -Method Post -UseBasicParsing -Headers $Headers -ContentType 'application/json' -Body ($utf8.GetBytes($body)) -TimeoutSec 30
        [IO.File]::Move($Path, ($Path + '.sent'))
    } catch {
        if ($_.Exception -is [Net.WebException] -and $_.Exception.Response -and
            [int]$_.Exception.Response.StatusCode -in 409,422) { [IO.File]::Move($Path, ($Path + '.needs-review')) }
        throw
    }
}

try {
    if ($Mode -in 'Install','Preflight') { Check-Writer; exit 0 }
    # POSSRV is also used by another branch. Verify Ada identity before claiming or starting Morning.
    $identity = Open-003Sql
    $identity.Dispose()
    if ($Mode -eq 'Capture') {
        if (!$SyncRunId) { throw 'A successful Morning run ID is required.' }
        [void](Get-SnapshotFile (Invoke-Morning $SyncRunId))
        exit 0
    }
    $keys = Read-LocalKeys
    $headers = @{ 'X-Stock-Count-Job-Key' = $keys.receiver }
    Get-ChildItem -LiteralPath $state -Filter 'receipt-*.json' -File | ForEach-Object {
        Flush-Receipt $_.FullName $headers
    }
    $response = Invoke-WebRequest -Uri "$jobsRoute/claim" -Method Post -UseBasicParsing -Headers $headers -ContentType 'application/json' -Body '{"allowApply":true}' -TimeoutSec 30
    if ($response.StatusCode -eq 204) { return }
    $claim = $response.Content | ConvertFrom-Json
    $job = $claim.job
    if ($job.jobId -cnotmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or
        $job.branch -cne '003' -or $job.warehouse -cne '001' -or $job.event -cne '2026-12') {
        throw 'Queue response is outside the installed scope.'
    }
    $sqlMode = if ($claim.phase -ceq 'apply') { 'Apply' } else { 'Preview' }
    try {
        if ($job.kind -ceq 'prepare' -and $claim.phase -ceq 'preview') {
            $reuse = $job.PSObject.Properties['reuseSyncRunId']
            $id = Invoke-Morning $(if ($reuse) { $reuse.Value } else { '' })
            $uploadParams = @{
                Uri="$api/api/sync/stock-count-snapshots-003"; Method='Post'; UseBasicParsing=$true
                ContentType='application/json'; Headers=@{ 'X-Stock-Count-Upload-Key'=$keys.upload }
                InFile=(Get-SnapshotFile $id); TimeoutSec=60
            }
            $saved = Invoke-RestMethod @uploadParams
            $receipt = [ordered]@{ jobId=$job.jobId; status='snapshot_ready'; syncRunId=$id; summary=$saved.summary }
        } elseif ($job.kind -ceq 'count' -and $claim.phase -cin 'preview','apply') {
            Import-Module (Join-Path $PSScriptRoot 'StockCount003Job.psm1') -Force
            $plan = ConvertTo-StockCount003Plan -Job $job
            $conn = Open-003Sql
            try {
                $receipt = Invoke-StockCount003Job -Plan $plan -Mode $sqlMode -Connection $conn -AdaOperator $AdaOperator
            } finally { $conn.Dispose() }
        } else { throw 'Unsupported 003 stock-count job.' }
    } catch {
        $message = $_.Exception.Message
        $receipt = [ordered]@{ jobId=$job.jobId; branch='003'; warehouse='001'; event='2026-12'; mode=$sqlMode
            status=$(if ($job.kind -eq 'prepare') { 'blocked' } else { 'needs_review' })
            documents=@(); reason=$message.Substring(0,[Math]::Min(500,$message.Length))
        }
    }
    $receiptFile = Join-Path $state ("receipt-" + $job.jobId + '-' + $claim.phase + '.json')
    Save-Json $receiptFile ([ordered]@{ leaseId=$claim.leaseId; phase=$claim.phase; sourceSha256=$claim.sourceSha256; receipt=$receipt })
    Flush-Receipt $receiptFile $headers
} catch {
    Save-Json (Join-Path $state 'error.json') ([ordered]@{ at=[datetime]::Now.ToString('o'); mode=$Mode; message=$_.Exception.Message })
    throw
}
