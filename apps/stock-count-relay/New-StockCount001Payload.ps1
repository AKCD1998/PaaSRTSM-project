[CmdletBinding()]
param([Parameter(Mandatory)][string]$Destination)

$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '004'
[void][IO.Directory]::CreateDirectory($Destination)
$entryNames = @('Install-StockCount004Writer.sql','Read-StockCard004.sql','Run-StockCount004.ps1','StockCount004Job.psm1')
foreach ($entry in $entryNames) {
    $text = [IO.File]::ReadAllText((Join-Path $source $entry))
    # The branches have verified matching document numbering, settings, and table shape.
    $text = $text.Replace('SERVER004','SC_001').Replace('004','001').Replace(
        'C:\Users\Administrator\Desktop\RxAuu\apps\adapos-sync\logs',
        'C:\RxAuu\SC-StockDay-Ordering\apps\adapos-sync\logs')
    $encoding = [Text.UTF8Encoding]::new($entry.EndsWith('.ps1') -or $entry.EndsWith('.psm1'))
    [IO.File]::WriteAllText((Join-Path $Destination ($entry.Replace('004','001'))),$text,$encoding)
}
