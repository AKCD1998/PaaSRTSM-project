$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
Import-Module (Join-Path $PSScriptRoot '../../apps/store-close-relay/StoreClose004Preview.psm1') -ErrorAction Stop
$uri = [uri]$env:SC004_TEST_API
if ($uri.Scheme -ne 'http' -or $uri.Host -ne '127.0.0.1') { throw 'Local fixture only.' }

$expected = [datetime]::new(2026, 12, 8)
$buddhist = [datetime]::new(2569, 12, 8)
$badBranch = @{ branchCode = '005'; phase = 'preview'; jobId = [guid]::NewGuid().ToString()
    leaseId = [guid]::NewGuid().ToString(); businessDate = '2026-12-08' }
$badPhase = $badBranch.Clone()
$badPhase.branchCode = '004'
$badPhase.phase = 'apply'
foreach ($invalidJob in @($badBranch, $badPhase)) {
    try {
        Invoke-StoreClose004PreviewPoll -SendRequest {
            param($path, $body)
            if ($path -ne '/claim') { throw 'Invalid job attempted a completion.' }
            $invalidJob
        } -ReadPreview { throw 'Invalid job attempted to read Ada.' }
        throw 'Invalid job was accepted.'
    } catch {
        if ($_.Exception.Message -ne 'Unexpected branch 004 Preview job or lease.') { throw }
    }
}

$headers = @{ 'X-Store-Close-Key' = $env:SC004_TEST_RECEIVER_KEY }
Invoke-StoreClose004PreviewPoll -SendRequest {
    param($path, $body)
    Invoke-RestMethod -Uri ($uri.AbsoluteUri + $path) -Method POST -Headers $headers -ContentType 'application/json' `
        -Body ($body | ConvertTo-Json -Depth 5 -Compress)
} -ReadPreview {
    param($day)
    if ($day -ne $expected) { throw 'Expected the original business date.' }
    $window = Get-StoreClose004DateWindow -BusinessDate $day -Calendar 'Buddhist'
    if ($window.Day -ne $buddhist -or $window.OtherDay -ne $expected) { throw 'Calendar conversion failed.' }
    @{
        status = 'previewed'; processorConfigured = $false
        activeDocuments = 2; markedDocuments = 1; unmarkedDocuments = 1; bufferedDocuments = 0
        registerBillsAwaitingUpload = 2; registerBillsNotReady = 1; registerBillsOpenShift = 1
    }
} | ConvertTo-Json -Depth 6 -Compress
