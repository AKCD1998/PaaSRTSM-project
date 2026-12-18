$ErrorActionPreference='Stop'
if ([Environment]::MachineName -ine 'POSSRV' -or [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne 'S-1-5-18') {throw 'Wrong StockCount target or task principal'}
$exchangeRoot=$PSScriptRoot
$receipt=Join-Path $exchangeRoot 'init-result.json'
$rsa=[Security.Cryptography.RSACng]::new(3072)
try{
    $launcher=Join-Path $exchangeRoot 'Run-StockCount005.ps1'
    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $launcher -Mode Install -AdaOperator dao1
    if ($LASTEXITCODE -ne 0) {
        $errFile=Join-Path $exchangeRoot 'state\error.json'
        if (Test-Path -LiteralPath $errFile) { throw ([IO.File]::ReadAllText($errFile) | ConvertFrom-Json).message }
        throw 'Writer install failed'
    }
    $install=([IO.File]::ReadAllText((Join-Path $exchangeRoot 'state\Install.json')) | ConvertFrom-Json)
    if ($install.WriterInstalled -ne 1 -or $install.OperatorExists -lt 1 -or $install.HistoricalDraftShape -lt 1 -or $install.NumberFormat -lt 1 -or $install.CompanyVatOK -ne 1) {throw 'Writer install report differs from verified target'}
    $public=$rsa.ExportParameters($false)
    $peer=@{machine='POSSRV';purpose='stockcount005';modulus=[Convert]::ToBase64String($public.Modulus);exponent=[Convert]::ToBase64String($public.Exponent)}
    $request=Join-Path $exchangeRoot 'bootstrap-public.json'
    $response=Join-Path $exchangeRoot 'bootstrap-encrypted.json'
    [IO.File]::WriteAllText("$request.tmp",($peer|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
    [IO.File]::Move("$request.tmp",$request)
    $until=[datetime]::UtcNow.AddMinutes(3)
    while (!(Test-Path -LiteralPath $response -PathType Leaf)) {
        if ([datetime]::UtcNow -gt $until) {throw 'Timed out waiting for encrypted StockCount keys'}
        Start-Sleep -Milliseconds 800
    }
    $envelope=[IO.File]::ReadAllText($response)|ConvertFrom-Json
    if ($envelope.purpose -cne 'stockcount005') {throw 'Incorrect encrypted key audience'}
    $out=@{}
    foreach($role in @('receiver','upload')) {
        $plain=$rsa.Decrypt([Convert]::FromBase64String($envelope.$role),[Security.Cryptography.RSAEncryptionPadding]::OaepSHA256)
        try {
            $value=[Text.Encoding]::UTF8.GetString($plain)
            if ($value -cnotmatch '^[!-~]{32,200}$') { throw 'Unexpected key shape' }
            $out[$role]=ConvertFrom-SecureString (ConvertTo-SecureString $value -AsPlainText -Force)
            $value=$null
        } finally { [Array]::Clear($plain,0,$plain.Length) }
    }
    $dest=Join-Path $exchangeRoot 'keys.dpapi'
    [IO.File]::WriteAllText("$dest.tmp", ($out|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
    [IO.File]::Move("$dest.tmp",$dest)
    $status=@{status='installed';writerInstalled=$install.WriterInstalled;principal=$install.WindowsLogin;warehouse=$install.warehouse;operator='dao1'}
} catch { $status=@{status='failed';error=$_.Exception.GetBaseException().Message} }
finally {
    $rsa.Dispose()
    foreach($file in @('bootstrap-public.json','bootstrap-encrypted.json','bootstrap-public.json.tmp')) { [IO.File]::Delete((Join-Path $exchangeRoot $file)) }
}
[IO.File]::WriteAllText($receipt,($status|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
if($status.status -ne 'installed'){exit 1}
