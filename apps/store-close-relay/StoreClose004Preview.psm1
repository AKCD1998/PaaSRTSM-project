Set-StrictMode -Version 2.0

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
    param([Parameter(Mandatory)][string]$TemplateFile)

    $sql = [IO.File]::ReadAllText($TemplateFile).Replace([string][char]13 + [char]10, [string][char]10)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($sql))).Replace('-', '')
    } finally { $sha.Dispose() }
    if ($digest -ine '3C82EB3019D1E48E7BE14908753E2243EC63BDD1515F04583736AE23D739D74A') {
        throw 'The reviewed 005 SQL template has changed.'
    }
    # Only the fixed branch literals and its lock name change.
    return $sql.Replace("'005'", "'004'").Replace('SC_StoreClose_005', 'SC_StoreClose_004').Replace('005/001', '004/001').Replace('branch 005 close', 'branch 004 close')
}

function Invoke-StoreClose004Poll {
    param(
        [Parameter(Mandatory)][scriptblock]$SendRequest,
        [Parameter(Mandatory)][scriptblock]$ReadPreview,
        [scriptblock]$RunApply,
        [scriptblock]$DeliverReceipt,
        [switch]$AllowApply
    )

    if ($AllowApply -and (!$RunApply -or !$DeliverReceipt)) { throw 'Apply requires a processor and durable receipts.' }
    $job = & $SendRequest '/claim' @{ allowApply = $AllowApply.IsPresent }
    if ($null -eq $job) { return @{ status = 'idle' } }

    $id = [guid]::Empty
    $lease = [guid]::Empty
    $day = [datetime]::MinValue
    $culture = [Globalization.CultureInfo]::InvariantCulture
    if ($job.branchCode -cne '004' -or $job.phase -cnotin @('preview', 'apply') -or
        ($job.phase -ceq 'apply' -and !$AllowApply) -or
        ![guid]::TryParseExact($job.jobId, 'D', [ref]$id) -or
        ![guid]::TryParseExact($job.leaseId, 'D', [ref]$lease) -or
        ![datetime]::TryParseExact($job.businessDate, 'yyyy-MM-dd', $culture,
            [Globalization.DateTimeStyles]::None, [ref]$day)) {
        throw 'Unexpected branch 004 Preview job or lease.'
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
        branchCode = '004'; businessDate = $job.businessDate
        phase = $job.phase; leaseId = $lease.ToString(); receipt = $receipt
    }
    if ($DeliverReceipt) { return & $DeliverReceipt $id $completion }
    & $SendRequest ('/{0}/complete' -f $id) $completion
}

Set-Alias -Name Invoke-StoreClose004PreviewPoll -Value Invoke-StoreClose004Poll
Export-ModuleMember -Function Get-StoreClose004DateWindow, Get-StoreClose004ProcessorSql, Invoke-StoreClose004Poll -Alias Invoke-StoreClose004PreviewPoll
