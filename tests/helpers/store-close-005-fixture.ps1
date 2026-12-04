$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '../../apps/store-close-relay/StoreClose005.psm1')
$baseUrl = [uri]$env:STORE_CLOSE_FIXTURE_HTTP
if ($baseUrl.Host -ne '127.0.0.1') { throw 'Loopback test only.' }
$send = {
    param($Method,$Path,$Data)
    $r = Invoke-WebRequest -UseBasicParsing -Method $Method -Uri ($baseUrl.AbsoluteUri + $Path) `
        -Headers @{ 'X-Store-Close-Key' = $env:STORE_CLOSE_FIXTURE_KEY } -ContentType 'application/json' `
        -Body (ConvertTo-Json -Depth 8 -InputObject $Data -Compress) -TimeoutSec 10
    if ($r.StatusCode -eq 204) { return $null }
    return $r.Content | ConvertFrom-Json
}
$deliver = {
    param($Id,$Data)
    & $send 'POST' "/$Id/complete" $Data
}
$preview = {
    param($Day)
    if ($Day -isnot [datetime]) { throw 'Expected a parsed date.' }
    $snapshot = @{
        status = 'previewed'; processorConfigured = $true; activeDocuments = 31
        markedDocuments = 30; unmarkedDocuments = 1; bufferedDocuments = 0
        registerBillsAwaitingUpload = 5
        registerBillsNotReady = $(if ($env:STORE_CLOSE_FIXTURE_OUTCOME -eq 'register_busy') {5} else {0})
    }
    if ($env:STORE_CLOSE_FIXTURE_OUTCOME -in @('mixed', 'open_only', 'unknown_shift')) {
        $snapshot.registerBillsNotReady = 5
        $snapshot.registerBillsOpenShift = if ($env:STORE_CLOSE_FIXTURE_OUTCOME -eq 'unknown_shift') { 4 } else { 5 }
        if ($env:STORE_CLOSE_FIXTURE_OUTCOME -eq 'open_only') {
            $snapshot.markedDocuments = 31
            $snapshot.unmarkedDocuments = 0
        }
    }
    return $snapshot
}
$run = {
    param($Day)
    if ($env:STORE_CLOSE_FIXTURE_OUTCOME -eq 'failed') { throw 'Fixture processor stopped mid-run.' }
    if ($env:STORE_CLOSE_FIXTURE_ADA_DIR) {
        $processor = Join-Path $PSScriptRoot '../../apps/store-close-relay/Invoke-AdaStoreClose005.ps1'
        $result = & $processor -BusinessDate $Day -FixtureDirectory $env:STORE_CLOSE_FIXTURE_ADA_DIR `
            -ExpectedSqlSha256 $env:STORE_CLOSE_FIXTURE_SQL_SHA256 -Operator 'dao1'
        $operation = if ($result.counts.Bills -eq 0) { 'no_eligible_bills' } else { $true }
        return @{
            status='completed'; backupSetId=$result.backupSetId
            operations=@{ salesStock=$operation; receiptSummary=$operation; backup=$true }
            counts=@{ bills=$result.counts.Bills; cardRows=$result.counts.Cards; warehouseSkus=$result.counts.WarehouseCodes }
            evidence=$result.evidence
            registerBillsSkipped=$result.counts.SkippedRegisterBills
        }
    }
    if ($env:STORE_CLOSE_FIXTURE_OUTCOME -eq 'open_only') {
        return @{
            status='completed'; backupSetId=124; registerBillsSkipped=5
            operations=@{ salesStock='no_eligible_bills'; receiptSummary='no_eligible_bills'; backup=$true }
            evidence=@{ noEligibleBills=$true; backup=$true }
            counts=@{ bills=0; cardRows=0; warehouseSkus=0 }
        }
    }
    return @{
        status='completed'; backupSetId=123
        operations=@{ salesStock=$true; receiptSummary=$true; backup=$true }
        evidence=@{ warehouse=$true; stockCard=$true; saleStatus=$true; receiptSummary=$true; backup=$true }
        counts=@{ bills=31; cardRows=70; warehouseSkus=66 }
    }
}
Invoke-StoreClose005Poll -SendRequest $send -ReadPreview $preview -RunProcessor $run `
    -DeliverReceipt $deliver -AllowApply:($env:STORE_CLOSE_FIXTURE_APPLY -eq '1') |
    ConvertTo-Json -Depth 8 -Compress
