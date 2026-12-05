
Set-StrictMode -Version 2.0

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

Export-ModuleMember -Function Add-StoreCloseBillScope, Read-StoreCloseBillScope, Read-StoreClosePostedDocuments
