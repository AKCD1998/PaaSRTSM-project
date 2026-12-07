[CmdletBinding()]
param([guid]$FollowCompletedJob = [guid]::Empty)

# Existing task actions may still point to this script after an upgrade.
# Store Close is submitted explicitly and Morning is scheduled independently.
[pscustomobject]@{ branchCode = '001'; status = 'manual_only' } | ConvertTo-Json -Compress
