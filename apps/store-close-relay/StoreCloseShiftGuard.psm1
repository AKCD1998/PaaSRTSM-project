Set-StrictMode -Version 2.0

function Add-StoreCloseShiftGuard([string]$Sql) {
    $anchor = "  IF @rc < 0 RAISERROR('Another branch "
    $position = $Sql.IndexOf($anchor,[StringComparison]::Ordinal)
    if ($position -lt 0 -or $Sql.LastIndexOf($anchor,[StringComparison]::Ordinal) -ne $position) {
        throw 'Cannot locate the transaction guard in the reviewed Store Close processor.'
    }
    $lineEnd = $Sql.IndexOf([char]10,$position)
    if ($lineEnd -lt 0) { throw 'Invalid Store Close SQL.' }
    $gate = @'
  IF EXISTS (
      SELECT 1 FROM dbo.TPSTLogIn WITH (UPDLOCK,HOLDLOCK)
      WHERE ISNULL(FTPosCode,'')<>'' AND FTLogStatus='1'
  ) OR EXISTS (
      SELECT 1 FROM dbo.TPSTLogInSub WITH (UPDLOCK,HOLDLOCK)
      WHERE ISNULL(FTPosCode,'')<>'' AND FTLogStatus='1'
  )
    RAISERROR('POS shifts must all be closed before scheduled Store Close.',16,1);
'@
    return $Sql.Insert($lineEnd+1,$gate+[Environment]::NewLine)
}

Export-ModuleMember -Function Add-StoreCloseShiftGuard
