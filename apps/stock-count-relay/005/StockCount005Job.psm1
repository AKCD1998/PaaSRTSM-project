Set-StrictMode -Version Latest

$script:DashLabel = 'H เป็นขีด'
$script:BlankLabel = 'H ยังว่าง'

function Get-JobField($Object, [string]$Name) {
    $property = $Object.PSObject.Properties[$Name]
    if ($null -ne $property) { return $property.Value }
    return $null
}

function Get-Utf8Sha256([string]$Text) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-', '').ToLowerInvariant()
    } finally { $sha.Dispose() }
}

function Assert-RowIdentity($Row) {
    if (($Row.row -isnot [int] -and $Row.row -isnot [long]) -or $Row.row -lt 3 -or $Row.row -gt 1048576) {
        throw 'Source row must be a valid Excel row number.'
    }
    if ($Row.sku -isnot [string] -or $Row.sku -cnotmatch '^[!-~]{1,20}$' -or
        $Row.barcode -isnot [string] -or $Row.barcode -cnotmatch '^[!-~]{1,25}$' -or
        $Row.unit -isnot [string] -or $Row.unit.Length -lt 1 -or $Row.unit.Length -gt 50 -or
        $Row.unit.Trim() -cne $Row.unit -or $Row.unit -match '[\p{Cc}\p{Cs}\u2028\u2029]') {
        throw "Invalid SKU, barcode, or unit on source row $($Row.row)."
    }
}

function ConvertTo-StockCount005Plan {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Job)

    if ($Job.version -ne 1 -or $Job.jobId -isnot [string] -or $Job.jobId -cnotmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or
        $Job.branch -isnot [string] -or $Job.branch -cne '005' -or $Job.warehouse -isnot [string] -or $Job.warehouse -cne '001' -or $Job.event -cne '2026-12' -or
        $Job.files -isnot [array] -or $Job.files.Count -notin (1..3)) {
        throw 'Expected a version 1 job for the verified 005/001 Retail December 2026 target.'
    }

    $skuSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $barcodeSet = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $categorySet = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $groups = [Collections.Generic.List[object]]::new()
    $heldRows = [Collections.Generic.List[object]]::new()
    $xml = [Xml.XmlDocument]::new()
    $root = $xml.CreateElement('job')
    [void]$xml.AppendChild($root)
    $root.SetAttribute('id', $Job.jobId)
    if ($Job.pilot -isnot [bool]) { throw 'The queue must identify whether this is a pilot.' }
    $root.SetAttribute('pilot', $(if ($Job.pilot) { '1' } else { '0' }))

    foreach ($file in $Job.files) {
        if ($file.category -cnotin @('common', 'normal', 'pharmacy') -or -not $categorySet.Add($file.category) -or
            $file.sha256 -isnot [string] -or $file.sha256 -cnotmatch '^[a-f0-9]{64}$' -or
            $file.records -isnot [array] -or ($file.records.Count -lt 1 -or $file.records.Count -gt 3000)) {
            throw 'Job must contain distinct valid categories with the reviewed Excel SHA-256 and one to 3000 rows each.'
        }

        $approvedHolds = @{}
        $approvedHoldField = $file.PSObject.Properties['approvedHolds']
        if ($null -ne $approvedHoldField) {
            if ($approvedHoldField.Value -isnot [array]) { throw 'Approved holds must be an array.' }
            foreach ($hold in $approvedHoldField.Value) {
                $holdRow = $hold.row
                if (($holdRow -isnot [int] -and $holdRow -isnot [long]) -or $approvedHolds.ContainsKey([int]$holdRow) -or
                    $hold.reason -cnotin @('blank', 'dash')) {
                    throw 'Each approved hold needs a distinct source row and blank or dash reason.'
                }
                $approvedHolds.Add([int]$holdRow, $hold)
            }
        }

        $rowSet = [Collections.Generic.HashSet[int]]::new()
        $lines = [Collections.Generic.List[object]]::new()
        $zeros = 0
        foreach ($row in ($file.records | Sort-Object row)) {
            Assert-RowIdentity $row
            if (!$rowSet.Add([int]$row.row) -or !$skuSet.Add($row.sku) -or !$barcodeSet.Add($row.barcode)) {
                throw "A source row, SKU, or barcode is duplicated at $($file.category) row $($row.row)."
            }

            $qty = Get-JobField $row 'quantity'
            if ($null -ne $qty -and $qty -isnot [string]) { throw 'Count quantities must be decimal strings.' }
            $reasons = @(Get-JobField $row 'reasons' | Where-Object { $_ })
            if ($null -eq $qty -or $qty -ceq '' -or $qty -ceq '-') {
                $hold = $approvedHolds[[int]$row.row]
                $reason = if ($qty -ceq '-' -or ($reasons.Count -eq 1 -and $reasons[0] -ceq $script:DashLabel)) { 'dash' } else { 'blank' }
                $approved = $null -ne $hold -and $hold.sku -ceq $row.sku -and $hold.barcode -ceq $row.barcode -and
                    $hold.reason -ceq $reason -and ($reasons.Count -eq 0 -or
                        ($reasons.Count -eq 1 -and $reasons[0] -ceq $(if ($reason -eq 'dash') { $script:DashLabel } else { $script:BlankLabel })))
                if ($approved) { $approvedHolds.Remove([int]$row.row) }
                $heldRows.Add([pscustomobject]@{
                    category = $file.category; row = $row.row; sku = $row.sku; barcode = $row.barcode
                    reason = $reason; approved = $approved
                })
                continue
            }
            if ($reasons.Count -ne 0 -or $qty -isnot [string] -or $qty -cnotmatch '^(?:0|[1-9][0-9]{0,13})(?:\.[0-9]{1,6})?$') {
                throw "Use a verified numeric H value on $($file.category) row $($row.row)."
            }
            if ($qty.Contains('.')) { $qty = $qty.TrimEnd('0').TrimEnd('.') }
            if ($qty -ceq '0') { $zeros++ }
            # Field order and compact UTF-8 JSON match export_branch005.canonical.
            $lines.Add([ordered]@{ barcode = $row.barcode; count1 = $qty; row = [int]$row.row; sku = $row.sku; unit = $row.unit })
        }
        if ($approvedHolds.Count -gt 0) { throw 'An approved hold did not match an exact blank or dash in the job.' }
        if (!$lines.Count) { throw "Category $($file.category) has no confirmed result to save." }
        $digest = Get-Utf8Sha256 (ConvertTo-Json -InputObject ($lines.ToArray()) -Depth 4 -Compress)
        $groups.Add([pscustomobject]@{
            category = $file.category; sourceSha256 = $file.sha256; countDigest = $digest
            rows = $lines.Count; explicitZeroRows = $zeros
        })
        $group = $xml.CreateElement('group')
        $group.SetAttribute('category', $file.category)
        $group.SetAttribute('digest', $digest)
        $group.SetAttribute('rows', [string]$lines.Count)
        [void]$root.AppendChild($group)
        $sequence = 0
        foreach ($line in $lines) {
            $sequence++
            $element = $xml.CreateElement('line')
            $element.SetAttribute('row', [string]$line.row)
            $element.SetAttribute('seq', [string]$sequence)
            $element.SetAttribute('sku', $line.sku)
            $element.SetAttribute('barcode', $line.barcode)
            $element.SetAttribute('unit', $line.unit)
            $element.SetAttribute('qty', $line.count1)
            [void]$group.AppendChild($element)
        }
    }

    return [pscustomobject]@{
        jobId = $Job.jobId; branch = '005'; warehouse = '001'; event = '2026-12'; pilot = $Job.pilot
        groups = $groups.ToArray(); heldRows = $heldRows.ToArray(); sqlXml = $xml.OuterXml
    }
}

function Invoke-StockCount005Job {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$Plan,
        [ValidateSet('Preview','Apply')][string]$Mode = 'Preview',
        [string]$AdaOperator = '',
        [Data.SqlClient.SqlConnection]$Connection
    )

    $receipt = [ordered]@{
        version = 1; jobId = $Plan.jobId; branch = $Plan.branch; warehouse = $Plan.warehouse
        event = $Plan.event; mode = $Mode; groups = $Plan.groups; heldRows = $Plan.heldRows
        documents = @()
    }
    if (@($Plan.heldRows | Where-Object { !$_.approved }).Count) {
        $receipt.status = 'needs_review'
        return [pscustomobject]$receipt
    }
    if ($Mode -eq 'Apply' -and $AdaOperator -cnotmatch '^[!-~]{1,20}$') {
        throw 'Apply requires the configured responsible Ada operator code.'
    }
    if ($null -eq $Connection -or $Connection.State -ne [Data.ConnectionState]::Open) {
        throw 'The dedicated SQL connection must be open.'
    }

    $cmd = $Connection.CreateCommand()
    $cmd.CommandType = [Data.CommandType]::StoredProcedure
    $cmd.CommandText = 'dbo.SCStockcount005_WriteGeneralDrafts'
    $cmd.CommandTimeout = 20
    $cmd.Parameters.Add('@Job', [Data.SqlDbType]::Xml).Value = $Plan.sqlXml
    $cmd.Parameters.Add('@Apply', [Data.SqlDbType]::Bit).Value = ($Mode -eq 'Apply')
    $cmd.Parameters.Add('@AdaOperator', [Data.SqlDbType]::VarChar, 20).Value = $AdaOperator
    $preview = @{}
    $documents = @{}
    $catalogueExceptions = [Collections.Generic.List[object]]::new()
    try {
        $reader = $cmd.ExecuteReader()
        try {
            do {
                $isPreview = $reader.FieldCount -eq 5 -and $reader.GetName(1) -eq 'CountRows'
                $isReceipt = $reader.FieldCount -eq 7 -and $reader.GetName(0) -eq 'Result'
                $isCatalogueIssue = $reader.FieldCount -eq 6 -and $reader.GetName(0) -eq 'Category' -and $reader.GetName(5) -eq 'ReviewReason'
                while ($reader.Read()) {
                    if ($isPreview) {
                        $preview.Add($reader.GetString(0), [pscustomobject]@{
                            rows = $reader.GetInt32(1); explicitZeroRows = $reader.GetInt32(2)
                        })
                    } elseif ($isCatalogueIssue) {
                        $catalogueExceptions.Add([ordered]@{
                            category = [string]$reader['Category']; row = [int]$reader['SourceRow']
                            sku = [string]$reader['SKU']; barcode = [string]$reader['Barcode']
                            unit = [string]$reader['UnitName']; reason = [string]$reader['ReviewReason']
                        })
                    } elseif ($isReceipt) {
                        $documents.Add($reader.GetString(1), [pscustomobject]@{
                            result = $reader.GetString(0); category = $reader.GetString(1)
                            documentNumber = $reader.GetString(2); rows = $reader.GetInt32(3)
                            branch = $reader.GetString(4); warehouse = $reader.GetString(5)
                            approved = $reader.GetInt32(6)
                        })
                    }
                }
            } while ($reader.NextResult())
        } finally { $reader.Dispose() }
    } catch {
        if ($Mode -eq 'Preview' -and $catalogueExceptions.Count -gt 0 -and
            $_.Exception.Message -match 'Resolve the branch catalogue exceptions') {
            $receipt.status = 'needs_review'
            $receipt.catalogueExceptions = $catalogueExceptions.ToArray()
            return [pscustomobject]$receipt
        }
        throw
    } finally { $cmd.Dispose() }

    if ($preview.Count -ne $Plan.groups.Count -or ($Mode -eq 'Apply' -and $documents.Count -ne $Plan.groups.Count)) {
        throw 'SQL did not return the expected preview or complete document receipt.'
    }
    $documentPattern = if ($Plan.pilot) { '^TEST00526-[0-9]{6}$' } else { '^IU00526-[0-9]{6}$' }
    foreach ($group in $Plan.groups) {
        $category = $group.category
        $verification = $preview[$category]
        if ($null -eq $verification -or $verification.rows -ne $group.rows -or
            $verification.explicitZeroRows -ne $group.explicitZeroRows) {
            throw "SQL preview differs from the input for $category."
        }
        if ($Mode -eq 'Apply') {
            $document = $documents[$category]
            if ($null -eq $document -or $document.result -cnotin @('SAVED','REPLAYED') -or
                $document.documentNumber -cnotmatch $documentPattern -or $document.rows -ne $group.rows -or
                $document.branch -cne '005' -or $document.warehouse -cne '001' -or $document.approved -ne 0) {
                throw "SQL did not confirm the unapproved draft for $category."
            }
        }
    }
    if ($Mode -eq 'Preview') {
        $receipt.status = 'previewed'
    } else {
        $receipt.documents = @($Plan.groups | ForEach-Object { $documents[$_.category] })
        $receipt.status = if (@($receipt.documents | Where-Object result -eq 'SAVED').Count) { 'saved' } else { 'replayed' }
    }
    return [pscustomobject]$receipt
}

Export-ModuleMember -Function ConvertTo-StockCount005Plan, Invoke-StockCount005Job
