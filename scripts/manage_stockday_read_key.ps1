[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('List','Create','Revoke')][string]$Action,
    [string]$Name,
    [ValidateSet('inventory','sales','ordering','catalog','customers','documents','operations')][string[]]$Areas,
    [ValidateRange(1,90)][int]$Days = 30,
    [guid]$KeyId
)

$ErrorActionPreference = 'Stop'
$base = 'https://paasrtsm-project.onrender.com'
$url = "$base/api/admin/automation-keys"
if ($Action -eq 'Create' -and ([string]::IsNullOrWhiteSpace($Name) -or !$Areas)) {
    throw 'Specify -Name and -Areas for this automation.'
}
if ($Action -eq 'Revoke' -and !$KeyId) { throw 'Specify -KeyId from List.' }

$account = Get-Credential -Message "StockDay admin for $base"
$login = @{
    username = $account.UserName
    password = $account.GetNetworkCredential().Password
} | ConvertTo-Json -Compress
try {
    $session = Invoke-RestMethod -Method Post -Uri "$base/admin/auth/login" -Body $login -ContentType 'application/json' -SessionVariable stockSession -MaximumRedirection 0
} finally {
    Remove-Variable login,account
}
try {
    if ($session.user.role -ne 'admin') { throw 'An admin account is required.' }
    $request = @{ WebSession=$stockSession; MaximumRedirection=0; Headers=@{ 'X-CSRF-Token'=$session.csrf_token } }
    switch ($Action) {
        List {
            (Invoke-RestMethod -Uri $url @request).keys | Select-Object id,name,areas,expires_at,last_used_at,revoked_at
        }
        Revoke {
            Invoke-RestMethod -Method Delete -Uri "$url/$KeyId" @request | Select-Object id,name,revoked_at
        }
        Create {
            $body = @{ name=$Name; areas=$Areas; expiresInDays=$Days } | ConvertTo-Json -Compress
            if (!(Get-Command Set-Clipboard -ErrorAction SilentlyContinue)) { throw 'Run on a desktop with a clipboard.' }
            $key = Invoke-RestMethod -Method Post -Uri $url -ContentType 'application/json' -Body $body @request
            try {
                $key | Select-Object id,name,areas,expires_at | Out-Host
                Set-Clipboard -Value $key.key
                $null = Read-Host 'Paste into the StockDay Network secret Value field now. After saving, press Enter to clear the current clipboard'
            } finally {
                if ((Get-Clipboard -Raw) -ceq $key.key) { Set-Clipboard -Value ([string]::Empty) }
                Remove-Variable key
            }
        }
    }
} finally {
    $null = Invoke-RestMethod -Method Post -Uri "$base/admin/auth/logout" -WebSession $stockSession -MaximumRedirection 0 -Headers @{ 'X-CSRF-Token'=$session.csrf_token }
}
