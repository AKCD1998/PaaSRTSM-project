
Set-StrictMode -Version 2.0

function Get-StoreCloseBackupFolder([ValidateSet('001','003','004','005')][string]$Branch) {
    if ($Branch -ceq '003') { return 'C:\ProgramData\SCStockCount003\Backups' }
    return 'D:\X-Database\Tawin\BackUp_DB'
}

function Measure-StoreCloseBackupCapacity {
    param([string]$Folder, [long]$DatabaseBytes, [long]$FreeBytes, [bool]$FolderExists)
    # A full uncompressed backup is bounded conservatively by allocated database
    # files. Leave 1 GiB for filesystem/OS activity during backup.
    $required = $DatabaseBytes + 1GB
    return @{
        folder=$Folder; databaseBytes=$DatabaseBytes; freeBytes=$FreeBytes; requiredBytes=$required
        ready=($FolderExists -and $DatabaseBytes -gt 0 -and $FreeBytes -ge $required)
        checkedAt=[datetimeoffset]::UtcNow.ToString('o')
    }
}

function Get-StoreCloseBackupCapacity {
    param([Data.SqlClient.SqlConnection]$Connection, [string]$Folder)
    $cmd = $Connection.CreateCommand()
    try {
        $cmd.CommandTimeout = 8
        $cmd.CommandText = 'SELECT SUM(CONVERT(bigint,size))*8192 FROM sys.database_files'
        $databaseBytes = [long]$cmd.ExecuteScalar()
    } finally { $cmd.Dispose() }
    $exists = [IO.Directory]::Exists($Folder)
    $freeBytes = 0L
    if ($exists) {
        try { $freeBytes = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($Folder)).AvailableFreeSpace }
        catch { $exists = $false }
    }
    return Measure-StoreCloseBackupCapacity -Folder $Folder -DatabaseBytes $databaseBytes -FreeBytes $freeBytes -FolderExists $exists
}

function Add-StoreCloseBillScope([string]$Sql) {
    $marker = '/* BILL SCOPE */'
    if ($Sql.IndexOf($marker, [StringComparison]::Ordinal) -lt 0 -or
        $Sql.IndexOf($marker, [StringComparison]::Ordinal) -ne $Sql.LastIndexOf($marker, [StringComparison]::Ordinal)) {
        throw 'Expected one Ada bill assessment marker.'
    }
    $path = Join-Path $PSScriptRoot 'Classify-AdaStoreClose.sql'
    $source = [IO.File]::ReadAllText($path).Replace([string][char]13 + [char]10, [string][char]10)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($source))).Replace('-','') }
    finally { $sha.Dispose() }
    if ($actual -cne '21AD28B060021ED614E7F40B0428C2F4AE761F60AA5C8BA169E122658367AA10') { throw 'The reviewed Ada bill classification SQL has changed.' }
    return $Sql.Replace($marker, $source)
}

function Read-StoreCloseBillScope($Rows) {
    $ready = [Collections.Generic.List[object]]::new()
    $waiting = [Collections.Generic.List[object]]::new()
    $review = [Collections.Generic.List[object]]::new()
    foreach ($row in $Rows) {
        $reason = [string]$row['Reason']
        $entry = [ordered]@{
            documentNumber = ([string]$row['DocNo']).Trim()
            documentType = ([string]$row['DocType']).Trim()
            reason = $reason
        }
        if ($reason -eq 'eligible') { $ready.Add($entry) }
        elseif ($reason -in 'shift_open','upload_pending') { $waiting.Add($entry) }
        else { $review.Add($entry) }
    }
    return @{ ready = $ready.ToArray(); waiting = $waiting.ToArray(); review = $review.ToArray() }
}

function Read-StoreClosePostedDocuments([Data.SqlClient.SqlDataReader]$Reader) {
    $documents = [Collections.Generic.List[object]]::new()
    while ($Reader.Read()) {
        $documents.Add([ordered]@{
            documentNumber = ([string]$Reader['PostedDocument']).Trim()
            documentType = ([string]$Reader['PostedType']).Trim()
            total = [string]([decimal]$Reader['DocumentTotal']).ToString('0.00',[Globalization.CultureInfo]::InvariantCulture)
            cardRows = [int]$Reader['DocumentCardRows']
        })
    }
    return $documents.ToArray()
}

Export-ModuleMember -Function Add-StoreCloseBillScope, Read-StoreCloseBillScope, Read-StoreClosePostedDocuments, Get-StoreCloseBackupFolder, Measure-StoreCloseBackupCapacity, Get-StoreCloseBackupCapacity
