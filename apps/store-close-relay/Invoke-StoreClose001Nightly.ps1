[CmdletBinding()]
param([guid]$FollowCompletedJob = [guid]::Empty)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version 2.0
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Import-Module (Join-Path $PSScriptRoot 'StoreRelayInstaller.psm1') -ErrorAction Stop
Import-Module (Join-Path $PSScriptRoot 'StoreRelaySchedule.psm1') -ErrorAction Stop

$profilePath = Join-Path $PSScriptRoot 'profile.json'
Test-RelayPrivatePath $PSScriptRoot
Test-RelayPrivatePath $profilePath
$settings = [IO.File]::ReadAllText($profilePath) | ConvertFrom-Json
$p = $settings.profile
if (!$p.bundled -or $p.branch -notin @('001','004','005') -or $p.machine -ine [Environment]::MachineName -or
    (Get-RelayInstallPath $p.branch) -ine $PSScriptRoot) { throw 'The installed branch binding does not match this PC.' }
$mutex = [Threading.Mutex]::new($false,"Global\SCRelayWizard-$($p.branch)")
$held = $false
$follow = $FollowCompletedJob -ne [guid]::Empty
if ($p.branch -cne '001') { throw 'This installation is for branch 001 only.' }
$date = Get-RelayThaiTime
$businessDate = $date.ToString('yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture)
$stateFile = Join-Path $PSScriptRoot "day-$businessDate.json"
$statusFile = Join-Path $PSScriptRoot 'last-status.json'

function Publish-RelayStatus([string]$Status,$Details = @{}) {
    Save-RelayJson $statusFile @{date=$businessDate; branch=$p.branch; at=(Get-RelayThaiTime).ToString('o'); status=$Status; details=$Details}
}

function Stop-WithReview([string]$Message) {
    $state.stage = 'needs_review'
    $state.reason = $Message
    Save-RelayJson $stateFile $state
    Publish-RelayStatus 'needs_review' @{jobId=$state.jobId; reason=$Message}
}

function Confirm-RelayJob($Current) {
    if (!$Current -or $Current.branchCode -cne $p.branch -or $Current.businessDate -cne $businessDate -or
        $Current.jobId -notmatch '^[0-9a-fA-F-]{36}$' -or ($state.jobId -and $Current.jobId -cne $state.jobId)) {
        throw 'Received a mismatched Store Close job.'
    }
}

function Invoke-WizardMorning {
    $task = Get-RelayMorningTask $p
    if ($state.stage -eq 'morning_ready') {
        if ($p.branch -eq '001') {
            $beforeMorning = Read-RelayDatabase $p
            if ($beforeMorning.openRegisters.Count -gt 0) {
                Publish-RelayStatus 'waiting_for_shifts' @{registers=$beforeMorning.openRegisters}
                return
            }
        }
        if ($task.State -ne 3) { Publish-RelayStatus 'waiting_for_morning_task' @{jobId=$state.jobId}; return }
        # Persist intent before launching. An interruption before receipt is investigated from
        # LastRunTime and the fresh log; the same nightly job does not start a second Morning.
        $state.morningRequestedAt = [datetime]::UtcNow.ToString('o')
        $state.stage = 'morning_requested'
        Save-RelayJson $stateFile $state
        [void]$task.Run($null)
        Publish-RelayStatus 'morning_requested' @{jobId=$state.jobId}
        return
    }
    $requested = [datetime]::Parse($state.morningRequestedAt,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind)
    if ($task.State -eq 3 -and $task.LastRunTime.ToUniversalTime() -ge $requested.AddSeconds(-1)) {
        if ($task.LastTaskResult -ne 0) { Stop-WithReview "Morning task returned $($task.LastTaskResult)."; return }
        $proof = Read-RelayMorningEvidence $p.morningLogs $requested $p.branch
        if ($proof) {
            $state.stage = 'completed'
            $state.morning = $proof
            Save-RelayJson $stateFile $state
            Publish-RelayStatus 'completed' @{jobId=$state.jobId; backupSetId=$state.backupSetId; morning=$state.morning}
            return
        }
    }
    if ([datetime]::UtcNow -gt $requested.AddMinutes(20)) { Stop-WithReview 'No verified new branch_stock APPLIED result from Morning.'; return }
    Publish-RelayStatus 'waiting_for_morning_evidence' @{jobId=$state.jobId}
}

try {
    try { $held = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (!$held -or (!$follow -and $date.TimeOfDay -lt (ConvertTo-RelayRunTime $p.time))) { return }
    if (Test-Path -LiteralPath $stateFile) {
        $state = ConvertFrom-Json ([IO.File]::ReadAllText($stateFile))
    } else {
        $state = [pscustomobject]@{stage='close'; jobId=''; recheckedSkipped=0; recheckedPreview=''; backupSetId=0; morningRequestedAt=''; morning=$null; reason=''}
    }
    if ($follow -and $state.jobId -and $state.jobId -cne $FollowCompletedJob.ToString('D')) {
        throw 'This store-close receipt belongs to a different job than the nightly coordinator.'
    }
    if ($state.stage -eq 'completed' -or $state.stage -eq 'needs_review') { return }
    if ($state.stage -in @('morning_ready','morning_requested')) { Invoke-WizardMorning; return }

    $probe = Read-RelayDatabase $p
    if ($probe.openRegisters.Count -gt 0) {
        Publish-RelayStatus 'waiting_for_shifts' @{registers=$probe.openRegisters}
        return
    }
    if (!$probe.canBackup -or !$probe.canUpdate) { Stop-WithReview 'The scheduled Windows identity has insufficient Ada SQL permissions.'; return }

    Add-Type -AssemblyName System.Security
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($settings.keys),$null,'LocalMachine')
    try { $keys = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json }
    finally { [Array]::Clear($bytes,0,$bytes.Length) }
    if ($follow) {
        $completedJob = (Invoke-RelayApi $p $keys.submit 'GET' ('/'+$FollowCompletedJob.ToString('D'))).body
        Confirm-RelayJob $completedJob
        if ($completedJob.phase -cne 'apply' -or $completedJob.status -cne 'completed' -or
            $completedJob.result.registerBillsSkipped -ne 0 -or $completedJob.result.backupSetId -le 0 -or
            $completedJob.result.operations.backup -ne $true) { return }
        $state.jobId = $completedJob.jobId
        $state.stage = 'morning_ready'
        $state.backupSetId = [int]$completedJob.result.backupSetId
        Save-RelayJson $stateFile $state
        Invoke-WizardMorning
        return
    }

    $job = if ($state.jobId) {
        (Invoke-RelayApi $p $keys.submit 'GET' ('/'+$state.jobId)).body
    } else { $null }
    if ($job) { Confirm-RelayJob $job }

    for ($step=0; $step -lt 5; $step++) {
        $decision = Get-RelayDecision -State $state -Now ([datetimeoffset]::UtcNow) -StartTime $p.time -Probe $probe -Job $job
        if ((Get-RelayThaiTime).ToString('yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture) -cne $businessDate) { return }
        switch ($decision) {
            'submit_preview' {
                $job = (Invoke-RelayApi $p $keys.submit 'POST' '' @{branchCode=$p.branch;businessDate=$businessDate}).body
                Confirm-RelayJob $job
                $state.jobId = $job.jobId
                Save-RelayJson $stateFile $state
            }
            'poll_receiver' {
                $probe = Read-RelayDatabase $p
                if ($probe.openRegisters.Count -gt 0) { Publish-RelayStatus 'waiting_for_shifts' @{registers=$probe.openRegisters}; return }
                Publish-RelayStatus 'waiting_for_receipt' @{jobId=$state.jobId; phase=$job.phase}
                return
            }
            'authorize_apply' {
                $probe = Read-RelayDatabase $p
                if ($probe.openRegisters.Count -gt 0) { Publish-RelayStatus 'waiting_for_shifts' @{registers=$probe.openRegisters}; return }
                $job = (Invoke-RelayApi $p $keys.submit 'POST' ('/'+$state.jobId+'/authorize') @{confirm=$true}).body
                Confirm-RelayJob $job
            }
            'recheck_after_shifts' {
                $job = (Invoke-RelayApi $p $keys.submit 'POST' ('/'+$state.jobId+'/recheck') @{}).body
                Confirm-RelayJob $job
            }
            'recheck_after_skipped' {
                $state.recheckedSkipped = [int]$job.result.registerBillsSkipped
                Save-RelayJson $stateFile $state
                $job = (Invoke-RelayApi $p $keys.submit 'POST' ('/'+$state.jobId+'/recheck') @{}).body
                Confirm-RelayJob $job
            }
            'refresh_preview' {
                $state.recheckedPreview = $job.updatedAt
                Save-RelayJson $stateFile $state
                $job = (Invoke-RelayApi $p $keys.submit 'POST' ('/'+$state.jobId+'/recheck') @{}).body
                Confirm-RelayJob $job
            }
            'morning_ready' {
                $state.stage = 'morning_ready'
                $state.backupSetId = [int]$job.result.backupSetId
                Save-RelayJson $stateFile $state
                Invoke-WizardMorning
                return
            }
            'waiting_for_receipt' {
                Publish-RelayStatus 'waiting_for_receipt' @{jobId=$state.jobId; phase=$job.phase}
                return
            }
            'needs_review' { Stop-WithReview "Store Close stopped at $($job.phase)/$($job.status). Inspect the job receipt."; return }
            default { Publish-RelayStatus $decision @{jobId=$state.jobId}; return }
        }
    }
    Publish-RelayStatus 'waiting_for_receipt' @{jobId=$state.jobId}
} catch {
    Publish-RelayStatus 'error' @{reason=$_.Exception.GetBaseException().Message}
    exit 1
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
