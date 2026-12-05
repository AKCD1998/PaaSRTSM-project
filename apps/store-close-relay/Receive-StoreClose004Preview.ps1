[CmdletBinding()]
param(
    [ValidateSet('001','004')][string]$Branch = '004',
    [ValidateSet('Identity','CheckOnly','Poll')][string]$Mode = 'Identity',
    [Parameter(Mandatory)][ValidatePattern('^(?:default|[A-Za-z][A-Za-z0-9_]{0,15})$')][string]$SqlInstance,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z][A-Za-z0-9_]{0,63}$')][string]$Database,
    [string]$ExpectedSqlServer,
    [ValidatePattern('^[0-9A-Za-z]{3,10}$')][string]$WarehouseCode,
    [ValidateSet('Gregorian','Buddhist')][string]$Calendar,
    [ValidatePattern('^TSHD[0-9]{3}$')][string[]]$RegisterTables,
    [datetime]$BusinessDate = [datetime]::Today,
    [switch]$EnableApply,
    [switch]$CompactPreview,
    [switch]$RequireClosedShifts,
    [ValidatePattern('^[A-Za-z0-9_.-]{1,20}$')][string]$Operator,
    [string]$StateDirectory = (Join-Path $PSScriptRoot 'state')
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'StoreCloseParitySql.psm1') -ErrorAction Stop
$machine = if ($Branch -eq '001') { 'SC_001' } else { 'SERVER004' }
if ([Environment]::MachineName -ine $machine) { throw "Run this script locally on $machine." }
if ($Branch -eq '001' -and $EnableApply -and !$RequireClosedShifts) {
    throw 'Branch 001 Apply requires all POS shifts to be closed.'
}
if ($CompactPreview -and ($Branch -cne '001' -or $EnableApply)) {
    throw 'Compact receipts are only supported during the branch 001 read-only rollout.'
}
if ($Mode -ne 'Identity' -and (!$ExpectedSqlServer -or !$WarehouseCode -or !$Calendar -or !$RegisterTables)) {
    throw 'Pin the verified SQL server, warehouse, date calendar and register tables before Preview.'
}
$RegisterTables = @($RegisterTables | Sort-Object -Unique)
$receiverKey = [Environment]::GetEnvironmentVariable("STORE_CLOSE_$($Branch)_RECEIVER_KEY", 'Process')
if ($Mode -eq 'Poll' -and ([string]$receiverKey).Length -lt 32) {
    throw "Configure the branch $Branch Preview receiver key."
}
Import-Module (Join-Path $PSScriptRoot 'StoreClose004Preview.psm1') -ErrorAction Stop
$processor = Join-Path $PSScriptRoot 'Invoke-AdaStoreClose004.ps1'
if ($EnableApply) {
    if ($Mode -ne 'Poll' -or $SqlInstance -ine 'SQLEXPRESS' -or $Database -cne 'AdaAcc' -or
        $ExpectedSqlServer -ine "$machine\SQLEXPRESS" -or $WarehouseCode -cne '001' -or
        $Calendar -cne 'Gregorian' -or ($RegisterTables -join ',') -cne 'TSHD001,TSHD002' -or !$Operator) {
        throw 'Apply requires the pinned AdaAcc production profile and an Ada operator.'
    }
    if (!(Test-Path -LiteralPath $processor -PathType Leaf)) { throw "Missing branch $Branch processor." }
    [void](Get-StoreClose004ProcessorSql (Join-Path $PSScriptRoot 'Close-Store005-ObservedSales.sql') -Branch $Branch)
}


function Read-DataSet($Connection, [string]$Sql, [hashtable]$Dates = @{}) {
    $command = $Connection.CreateCommand()
    $adapter = $null
    try {
        $command.CommandText = $Sql
        $command.CommandTimeout = 15
        $command.Parameters.Add('@Branch', [Data.SqlDbType]::VarChar, 3).Value = $Branch
        foreach ($name in $Dates.Keys) {
            $command.Parameters.Add($name, [Data.SqlDbType]::DateTime).Value =
                $(if ($null -eq $Dates[$name]) { [DBNull]::Value } else { $Dates[$name] })
        }
        $adapter = [Data.SqlClient.SqlDataAdapter]::new($command)
        $result = [Data.DataSet]::new()
        [void]$adapter.Fill($result)
        return ,$result
    } finally {
        if ($adapter) { $adapter.Dispose() }
        $command.Dispose()
    }
}

function Read-Ada004([datetime]$Day, [switch]$Evidence, [switch]$IdentityOnly) {
    $builder = [Data.SqlClient.SqlConnectionStringBuilder]::new()
    $builder['Data Source'] = if ($SqlInstance -ieq 'default') { 'lpc:.' } else { 'lpc:.\' + $SqlInstance }
    $builder['Initial Catalog'] = $Database
    $builder['Integrated Security'] = $true
    $builder['Pooling'] = $false
    $builder['Connect Timeout'] = 5
    $builder['Application Name'] = "SC Store Close $Branch Preview"
    $connection = [Data.SqlClient.SqlConnection]::new($builder.ConnectionString)
    try {
        $connection.Open()
        $target = Read-DataSet $connection @'
SET LOCK_TIMEOUT 2000;
SELECT CONVERT(nvarchar(128), SERVERPROPERTY('MachineName')) AS MachineName,
       CONVERT(nvarchar(128), SERVERPROPERTY('ServerName')) AS ServerName, DB_NAME() AS DatabaseName,
       CONVERT(nvarchar(32), SERVERPROPERTY('ProductVersion')) AS SqlVersion,
       compatibility_level AS CompatibilityLevel,
       (SELECT COUNT(*) FROM dbo.TCNMComp WHERE FTBchCode = @Branch) AS BranchMatches
FROM sys.databases WHERE database_id = DB_ID();
SELECT FTWahCode, FTWahName FROM dbo.TCNMWaHouse ORDER BY FTWahCode;
SELECT name FROM sys.tables WHERE schema_id = SCHEMA_ID('dbo') AND name LIKE 'TSHD[0-9][0-9][0-9]' ORDER BY name;
'@
        $identity = $target.Tables[0].Rows[0]
        if ($identity.MachineName -ine $machine -or $identity.DatabaseName -ine $Database -or
            [int]$identity.BranchMatches -ne 1 -or ($ExpectedSqlServer -and $identity.ServerName -ine $ExpectedSqlServer)) {
            throw "The local Ada server, database or branch record does not match branch $Branch."
        }
        $warehouses = @($target.Tables[1].Rows | ForEach-Object {
            @{ code = ([string]$_.FTWahCode).Trim(); name = ([string]$_.FTWahName).Trim() }
        })
        $tables = @($target.Tables[2].Rows | ForEach-Object { [string]$_.name })
        $source = @{
            machineName = [string]$identity.MachineName; sqlServer = [string]$identity.ServerName
            database = [string]$identity.DatabaseName; sqlVersion = [string]$identity.SqlVersion
            compatibilityLevel = [int]$identity.CompatibilityLevel; branchCode = $Branch
        }
        if ($IdentityOnly) { return $source + @{ warehouses = $warehouses; registerTables = $tables } }

        $selectedWarehouses = @($warehouses | Where-Object code -CEQ $WarehouseCode)
        if ($selectedWarehouses.Count -ne 1 -or $selectedWarehouses[0].name -ine 'Retail') { throw 'The pinned Retail warehouse was not found uniquely in Ada.' }
        if ($Branch -eq '001') {
            if ($WarehouseCode -cne '001' -or $selectedWarehouses[0].name -ine 'Retail') {
                throw 'Expected branch 001 warehouse 001 Retail.'
            }
            Assert-StoreClose001Layout $connection
        }
        $registerReads = foreach ($table in $RegisterTables) {
            if ($tables -cnotcontains $table) { throw 'A pinned register table is missing in Ada.' }
            "SELECT FTBchCode,FDShdDocDate,FTPosCode,FTLogCode,FTShdDocNo,FTShdDocType,FTShdStaPaid,FTShdStaDoc FROM dbo.[$table]"
        }
        $window = Get-StoreClose004DateWindow -BusinessDate $Day -Calendar $Calendar
        $sql = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Read-StoreClose004Preview.sql'))
        $sql = $sql.Replace('/* REGISTER_READS */', ($registerReads -join "`nUNION ALL`n"))
        if (($RegisterTables -join ',') -cne 'TSHD001,TSHD002') { throw 'Bill assessment requires the two verified register tables.' }
        $counts = Read-DataSet $connection (Add-StoreCloseBillScope $sql) @{ '@Day' = $window.Day; '@OtherDay' = $window.OtherDay }
        $row = $counts.Tables[0].Rows[0]
        $active = [int]$row.ActiveDocuments
        $marked = [int]$row.MarkedDocuments
        $alternate = [int]$row.AlternateDateRows
        $receipt = @{
            status = 'previewed'; processorConfigured = $EnableApply.IsPresent
            activeDocuments = $active; markedDocuments = $marked; unmarkedDocuments = $active - $marked
            bufferedDocuments = [int]$row.BufferedDocuments
            registerBillsAwaitingUpload = [int]$row.RegisterBillsAwaitingUpload
            registerBillsNotReady = [int]$row.RegisterBillsNotReady
            registerBillsOpenShift = [int]$row.RegisterBillsOpenShift
            billScope = Read-StoreCloseBillScope $counts.Tables[1].Rows
        }
        if ($Branch -eq '001') { $receipt.openRegisterCount = [int]$row.OpenRegisterCount }
        if ($alternate -gt 0) {
            if (!$Evidence) { throw 'Ada has receipts under the alternate date calendar.' }
            $receipt.status = 'blocked'
            $receipt.reason = 'alternate_date_rows'
        }
        if ($Evidence) {
            $receipt.evidence = $source + @{
                warehouseCode = $WarehouseCode; calendar = $Calendar; registerTables = $RegisterTables
                sqlDocumentDate = $window.Day.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
                alternateDateRows = $alternate
            }
        }
        return $receipt
    } finally { $connection.Dispose() }
}

if ($Mode -eq 'Identity') {
    Read-Ada004 -IdentityOnly | ConvertTo-Json -Depth 4 -Compress
    return
}
if ($Mode -eq 'CheckOnly') {
    Read-Ada004 -Day $BusinessDate -Evidence | ConvertTo-Json -Depth 5 -Compress
    return
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$queue = "https://paasrtsm-project.onrender.com/api/store-close-jobs-$Branch"
$headers = @{ 'X-Store-Close-Key' = $receiverKey }
$send = {
    param($suffix,$body)
    $response = Invoke-WebRequest -Uri ($queue + $suffix) -Method POST -Headers $headers -TimeoutSec 30 `
        -UseBasicParsing -MaximumRedirection 0 -ContentType 'application/json; charset=utf-8' `
        -Body ([Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 8 -Compress)))
    if ($response.StatusCode -eq 204) { return $null }
    $response.Content | ConvertFrom-Json
}

function Send-004Receipt([guid]$JobId, $Body, [string]$PendingPath) {
    try {
        $outbound = $Body
        if ($CompactPreview -and $Body.phase -ceq 'preview') {
            $outbound = ($Body | ConvertTo-Json -Depth 8 -Compress) | ConvertFrom-Json
            $outbound.receipt.PSObject.Properties.Remove('billScope')
        }
        $sent = & $send ('/{0}/complete' -f $JobId) $outbound
    } catch {
        $response = $_.Exception.Response
        if ($Body.phase -cne 'preview' -or $null -eq $response -or [int]$response.StatusCode -ne 409) { throw }
        $sent = @{ jobId = $JobId; status = 'preview_lease_expired' }
    }
    Move-Item -LiteralPath $PendingPath -Destination ($PendingPath -replace '\.pending\.json$', '.sent.json')
    return $sent
}

$mutex = [Threading.Mutex]::new($false, "Global\SCStoreClose$($Branch)Relay")
$acquired = $false
try {
    try { $acquired = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (!$acquired) { @{ status = 'busy' } | ConvertTo-Json -Compress; return }
    [void][IO.Directory]::CreateDirectory($StateDirectory)
    $utf8 = [Text.UTF8Encoding]::new($false)
    foreach ($file in Get-ChildItem -LiteralPath $StateDirectory -Filter '*.pending.json' -File | Sort-Object Name) {
        $saved = [IO.File]::ReadAllText($file.FullName, $utf8) | ConvertFrom-Json
        if ($saved.body.branchCode -cne $Branch -or $file.BaseName -cne "$($saved.jobId).$($saved.body.leaseId).pending") {
            throw "Unexpected branch $Branch local receipt."
        }
        Send-004Receipt $saved.jobId $saved.body $file.FullName | ConvertTo-Json -Depth 8 -Compress
    }

    $deliver = {
        param($jobId,$body)
        $pending = Join-Path $StateDirectory "$jobId.$($body.leaseId).pending.json"
        $temporary = "$pending.tmp"
        $json = @{ jobId = $jobId; body = $body } | ConvertTo-Json -Depth 8 -Compress
        [IO.File]::WriteAllText($temporary, $json, $utf8)
        Move-Item -LiteralPath $temporary -Destination $pending
        Send-004Receipt $jobId $body $pending
    }
    $apply = {
        param($day)
        if ($Branch -eq '001' -and $day.Date -ne [datetimeoffset]::UtcNow.ToOffset([timespan]::FromHours(7)).Date) {
            return @{ status = 'blocked'; reason = 'business_date_changed' }
        }
        $fresh = Read-Ada004 -Day $day
        if ($Branch -eq '001' -and $fresh.openRegisterCount -gt 0) {
            return @{ status = 'blocked'; reason = 'shifts_open' }
        }
        if ($fresh.registerBillsNotReady -ne $fresh.registerBillsOpenShift -or $fresh.bufferedDocuments -gt 0 -or
            ($Branch -eq '001' -and $fresh.registerBillsAwaitingUpload -gt 0)) {
            return @{ status = 'blocked'; reason = 'register_uploads_not_ready' }
        }
        if ($fresh.billScope.review.Count) {
            return @{ status = 'blocked'; reason = 'documents_need_review'; billScope = $fresh.billScope }
        }
        $options = @{ Branch=$Branch; BusinessDate=$day; Operator=$Operator }
        if ($RequireClosedShifts) { $options.RequireClosedShifts = $true }
        $result = & $processor @options
        if ($Branch -eq '001' -and $result.ContainsKey('status') -and $result.status -eq 'blocked') { return $result }
        $operation = if ($result.counts.Bills -eq 0) { 'no_eligible_bills' } else { $true }
        return @{
            status = 'completed'; backupSetId = $result.backupSetId
            operations = @{ salesStock = $operation; receiptSummary = $operation; backup = $true }
            evidence = $result.evidence
            counts = @{
                bills = $result.counts.Bills; cardRows = $result.counts.Cards; warehouseSkus = $result.counts.WarehouseCodes
            }
            registerBillsSkipped = $result.counts.SkippedRegisterBills
            postedDocuments = $result.postedDocuments
        }
    }
    $allowApply = $EnableApply.IsPresent
    if ($Branch -eq '001' -and $allowApply) {
        $today = [datetimeoffset]::UtcNow.ToOffset([timespan]::FromHours(7)).Date
        $current = Read-Ada004 -Day $today
        $allowApply = $current.openRegisterCount -eq 0 -and
            $current.registerBillsAwaitingUpload -eq 0 -and $current.bufferedDocuments -eq 0
        if (!$allowApply) {
            $preflight = @{
                status='waiting_for_registers'; branch='001'; businessDate=$today.ToString('yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)
                openRegisterCount=$current.openRegisterCount; uploadsPending=$current.registerBillsAwaitingUpload
                bufferedDocuments=$current.bufferedDocuments
            }
            Write-Verbose ($preflight | ConvertTo-Json -Compress)
        }
    }
    Invoke-StoreClose004Poll -Branch $Branch -SendRequest $send -ReadPreview { param($day) Read-Ada004 -Day $day } `
        -RunApply $apply -DeliverReceipt $deliver -AllowApply:$allowApply | ConvertTo-Json -Depth 8 -Compress
} finally {
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
