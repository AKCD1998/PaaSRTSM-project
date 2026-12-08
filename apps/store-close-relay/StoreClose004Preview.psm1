Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot 'StoreCloseParitySql.psm1') -ErrorAction Stop

function Get-StoreClose004DateWindow {
    param([datetime]$BusinessDate, [ValidateSet('Gregorian','Buddhist')][string]$Calendar)

    $gregorian = $BusinessDate.Date
    $year = $gregorian.Year + 543
    $buddhist = $null
    if ($gregorian.Day -le [datetime]::DaysInMonth($year, $gregorian.Month)) {
        $buddhist = [datetime]::new($year, $gregorian.Month, $gregorian.Day)
    }
    if ($Calendar -eq 'Buddhist') {
        if ($null -eq $buddhist) { throw 'Business date cannot be represented in the configured Ada calendar.' }
        return @{ Day = $buddhist; OtherDay = $gregorian }
    }
    return @{ Day = $gregorian; OtherDay = $buddhist }
}

function Get-StoreClose004ProcessorSql {
    param([Parameter(Mandatory)][string]$TemplateFile, [ValidateSet('001','003','004')][string]$Branch = '004')

    $sql = [IO.File]::ReadAllText($TemplateFile).Replace([string][char]13 + [char]10, [string][char]10)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($sql))).Replace('-', '')
    } finally { $sha.Dispose() }
    if ($digest -ine '40DA246CB2446400BF46395FA4E20B6EEEF76C19D268A2DA88DB6A287ADFC675') {
        throw 'The reviewed 005 SQL template has changed.'
    }
    $sql = $sql.Replace("'005'", "'$Branch'").Replace('SC_StoreClose_005', "SC_StoreClose_$Branch").Replace('005/001', "$Branch/001").Replace('branch 005 close', "branch $Branch close")
    if ($Branch -in @('001','003')) {
        # Ada Source_SQL 00.05.00 skips its sync log writes on databases without triggers.
        # Confirm trigger visibility and absence in the SQL transaction before omitting either write.
        $syncLog = @'
IF OBJECT_ID(N'dbo.STP_SYNxAddLogChange', N'P') IS NOT NULL
    EXEC dbo.STP_SYNxAddLogChange @WorkName,'{0}','{1}';
ELSE IF USER_NAME() <> N'dbo' OR EXISTS (SELECT 1 FROM sys.triggers)
    RAISERROR('Missing AdaSync logger; cannot prove that the native logger would skip this step.',16,1);
'@
        $sql = $sql.Replace("EXEC dbo.STP_SYNxAddLogChange @WorkName,'1','0';", ($syncLog -f '1','0'))
        $sql = $sql.Replace("EXEC dbo.STP_SYNxAddLogChange @WorkName,'0','1';", ($syncLog -f '0','1'))
    }
    return (Add-StoreCloseBillScope $sql)
}

function Invoke-StoreClose004Poll {
    param(
        [Parameter(Mandatory)][scriptblock]$SendRequest,
        [Parameter(Mandatory)][scriptblock]$ReadPreview,
        [scriptblock]$RunApply,
        [scriptblock]$DeliverReceipt,
        [ValidateSet('001','003','004')][string]$Branch = '004',
        [switch]$AllowApply
    )

    if ($AllowApply -and (!$RunApply -or !$DeliverReceipt)) { throw 'Apply requires a processor and durable receipts.' }
    $job = & $SendRequest '/claim' @{ allowApply = $AllowApply.IsPresent }
    if ($null -eq $job) { return @{ status = 'idle' } }

    $id = [guid]::Empty
    $lease = [guid]::Empty
    $day = [datetime]::MinValue
    $culture = [Globalization.CultureInfo]::InvariantCulture
    if ($job.branchCode -cne $Branch -or $job.phase -cnotin @('preview', 'apply') -or
        ($job.phase -ceq 'apply' -and !$AllowApply) -or
        ![guid]::TryParseExact($job.jobId, 'D', [ref]$id) -or
        ![guid]::TryParseExact($job.leaseId, 'D', [ref]$lease) -or
        ![datetime]::TryParseExact($job.businessDate, 'yyyy-MM-dd', $culture,
            [Globalization.DateTimeStyles]::None, [ref]$day)) {
        throw "Unexpected branch $Branch Preview job or lease."
    }

    try {
        $receipt = if ($job.phase -ceq 'apply') { & $RunApply $day } else { & $ReadPreview $day }
    } catch {
        $receipt = if ($job.phase -ceq 'apply') {
            @{ status = 'needs_review'; reason = 'processor_outcome_unknown' }
        } else {
            @{ status = 'blocked'; reason = 'preview_unavailable' }
        }
    }

    $completion = @{
        branchCode = $Branch; businessDate = $job.businessDate
        phase = $job.phase; leaseId = $lease.ToString(); receipt = $receipt
    }
    if ($DeliverReceipt) { return & $DeliverReceipt $id $completion }
    & $SendRequest ('/{0}/complete' -f $id) $completion
}

function Assert-StoreClose001Layout([Data.SqlClient.SqlConnection]$Connection) {
    $command = $Connection.CreateCommand()
    try {
        $command.CommandTimeout = 8
        $command.CommandText = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Check-StoreClose001Layout.sql'))
        $issue = $command.ExecuteScalar()
        if ($issue -and $issue -isnot [DBNull]) { throw "Ada SQL layout check failed: $issue" }
    } finally { $command.Dispose() }
}

Set-Alias -Name Invoke-StoreClose004PreviewPoll -Value Invoke-StoreClose004Poll
Export-ModuleMember -Function Get-StoreClose004DateWindow, Get-StoreClose004ProcessorSql, Invoke-StoreClose004Poll, Assert-StoreClose001Layout -Alias Invoke-StoreClose004PreviewPoll
