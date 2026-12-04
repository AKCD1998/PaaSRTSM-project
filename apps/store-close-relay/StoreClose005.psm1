Set-StrictMode -Version 2.0

function Invoke-StoreClose005Poll {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][scriptblock]$SendRequest,
        [Parameter(Mandatory)][scriptblock]$ReadPreview,
        [Parameter(Mandatory)][scriptblock]$RunProcessor,
        [Parameter(Mandatory)][scriptblock]$DeliverReceipt,
        [switch]$AllowApply
    )

    $job = & $SendRequest 'POST' '/claim' @{ allowApply = $AllowApply.IsPresent }
    if ($null -eq $job) { return [pscustomobject]@{ status = 'idle' } }

    $parsedId = [guid]::Empty
    $parsedLease = [guid]::Empty
    $parsedDate = [datetime]::MinValue
    $culture = [Globalization.CultureInfo]::InvariantCulture
    if ($job.branchCode -cne '005' -or $job.phase -cnotin @('preview', 'apply') -or
        ![guid]::TryParseExact($job.jobId, 'D', [ref]$parsedId) -or
        ![guid]::TryParseExact($job.leaseId, 'D', [ref]$parsedLease) -or
        ![datetime]::TryParseExact($job.businessDate, 'yyyy-MM-dd', $culture, [Globalization.DateTimeStyles]::None, [ref]$parsedDate)) {
        throw 'Unexpected store-close job identity.'
    }

    $startedApply = $false
    try {
        if ($job.phase -ceq 'preview') {
            $receipt = & $ReadPreview $parsedDate
        } elseif (!$AllowApply) {
            $receipt = @{ status = 'blocked'; reason = 'processor_disabled' }
        } else {
            $startedApply = $true
            $receipt = & $RunProcessor $parsedDate
        }
    } catch {
        $receipt = if ($startedApply) {
            @{ status = 'needs_review'; reason = 'processor_outcome_unknown' }
        } else {
            @{ status = 'blocked'; reason = 'preview_unavailable' }
        }
    }

    $completion = @{
        branchCode = '005'; businessDate = $job.businessDate
        phase = $job.phase; leaseId = $job.leaseId; receipt = $receipt
    }
    & $DeliverReceipt $job.jobId $completion
}

Export-ModuleMember -Function Invoke-StoreClose005Poll
