
[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$relay=Join-Path $PSScriptRoot '../../apps/store-close-relay'
Import-Module (Join-Path $relay 'StoreClose004Preview.psm1') -Force
Import-Module (Join-Path $relay 'StoreCloseParitySql.psm1') -Force
$processor=Get-StoreClose004ProcessorSql (Join-Path $relay 'Close-Store005-ObservedSales.sql')
$scope=Add-StoreCloseBillScope @'
SET NOCOUNT ON;
DECLARE @branch varchar(3); SET @branch='004';
/* BILL SCOPE */
SELECT DISTINCT DocNo,DocType,Reason FROM #RelayAssessment ORDER BY DocNo,DocType;
'@
$conn=[Data.SqlClient.SqlConnection]::new('Data Source=(localdb)\SCStoreClose005Verify;Initial Catalog=AdaAccParity004;Integrated Security=SSPI;Pooling=False;Connect Timeout=10')
$conn.Open()
$transaction=$null

function Query([string]$Sql,[hashtable]$Parameters=@{}) {
    $cmd=$conn.CreateCommand()
    if($transaction){$cmd.Transaction=$transaction}
    $cmd.CommandText=$Sql
    $cmd.CommandTimeout=120
    foreach($key in $Parameters.Keys){
        $type=if($Parameters[$key] -is [datetime]){[Data.SqlDbType]::DateTime}else{[Data.SqlDbType]::VarChar}
        $cmd.Parameters.Add($key,$type).Value=$Parameters[$key]
    }
    $adapter=[Data.SqlClient.SqlDataAdapter]::new($cmd)
    $ds=[Data.DataSet]::new()
    try{[void]$adapter.Fill($ds);return ,$ds}finally{$adapter.Dispose();$cmd.Dispose()}
}

function Apply-Fixture([datetime]$Day) {
    $tag='TEST004'+[guid]::NewGuid().ToString('N').Substring(0,12)
    $sets=(Query $processor @{Day=$Day;WorkName=$tag;Operator='dao1'}).Tables
    $summary=@($sets|Where-Object {$_.Columns.Contains('BillCount')})
    if($summary.Count -ne 1 -or $summary[0].Rows.Count -ne 1){throw 'Missing Apply receipt'}
    $row=$summary[0].Rows[0]
    $detail=@($sets|Where-Object {$_.Columns.Contains('PostedDocument')})
    $number=if($detail.Count){$detail[0].Rows.Count}else{0}
    if($number -ne $row.BillCount){throw 'Missing document receipts'}
    return @{bills=[int]$row.BillCount;cards=[int]$row.CardCount;skus=[int]$row.WarehouseCodes;skipped=[int]$row.SkippedRegisterBills}
}

function Check-Replay([datetime]$Day,[int]$TotalCards){
    $repeat=Apply-Fixture $Day
    if($repeat.bills -ne 0 -or $repeat.cards -ne 0){throw 'Duplicate processing on replay'}
    $actual=(Query "SELECT COUNT(*) FROM dbo.TCNTPdtStkCard WHERE FTBchCode='004' AND FTWahCode='001' AND FDStkDate=@day AND FTStkType IN ('3','4')" @{day=$Day}).Tables[0].Rows[0][0]
    if($actual -ne $TotalCards){throw 'Stock Card changed on replay'}
}

function Copy-FixtureRows([string]$Table,[hashtable]$Overrides,[datetime]$Day){
    if($Table -cnotin 'TPSTSalHD','TPSTSalDT'){throw 'Unexpected fixture table'}
    $columns=@((Query "SELECT name FROM sys.columns WHERE object_id=OBJECT_ID('dbo.$Table') AND is_identity=0 AND is_computed=0 AND system_type_id<>189 ORDER BY column_id").Tables[0].Rows | ForEach-Object {$_.name})
    $insert=($columns|ForEach-Object {'['+$_+']'}) -join ','
    $values=($columns|ForEach-Object {if($Overrides.ContainsKey($_)){$Overrides[$_]}else{'s.['+$_+']'}}) -join ','
    [void](Query "INSERT dbo.$Table ($insert) SELECT $values FROM dbo.$Table s JOIN dbo.SCStoreCloseParityCases x ON x.Original=s.FTShdDocNo AND x.Kind=s.FTShdDocType WHERE s.FTBchCode='004'" @{day=$Day})
}

try {
    $guard=(Query "SELECT CASE WHEN DB_NAME()='AdaAccParity004' AND @@SERVERNAME LIKE '%LOCALDB#%' AND EXISTS(SELECT 1 FROM dbo.TCNMComp WHERE FTBchCode='004') THEN 1 ELSE 0 END").Tables[0].Rows[0][0]
    if($guard -ne 1){throw 'Run only against the isolated backup 1254 LocalDB clone'}
    $day=[datetime]::new(2026,12,5)
    $transaction=$conn.BeginTransaction()
    $before=(Query "SELECT COUNT(*) FROM dbo.TCNTPdtStkCard WHERE FTBchCode='004' AND FTWahCode='001' AND FDStkDate=@day AND FTStkType IN ('3','4')" @{day=$day}).Tables[0].Rows[0][0]
    $ready=@((Query $scope @{Day=$day}).Tables[0].Rows|Where-Object Reason -eq 'eligible')
    if($ready.Count -ne 53){throw 'Backup 1254 does not show the original 53 eligible bills'}
    $posted=Apply-Fixture $day
    if($posted.bills -ne 53 -or $posted.skipped -ne 23){throw 'Backup replay differs from the recorded counts'}
    Check-Replay $day ($before+$posted.cards)
    ConvertTo-Json -InputObject @{test='backup 1254';result=$posted;replay='no changes'} -Compress
    $transaction.Rollback()
    $transaction=$null

    foreach($policy in '2','1'){
        $transaction=$conn.BeginTransaction()
        $day=[datetime]::new(2026,12,30)
        [void](Query @'
CREATE TABLE dbo.SCStoreCloseParityCases (Original varchar(30) NOT NULL,Kind varchar(1) NOT NULL,NewDoc varchar(30) PRIMARY KEY);
INSERT dbo.SCStoreCloseParityCases
SELECT TOP 1 h.FTShdDocNo,'1','P004-MIXED'
FROM dbo.TPSTSalHD h WHERE h.FTBchCode='004' AND h.FTWahCode='001' AND h.FTShdDocType='1' AND h.FTShdStaPrcDoc='1'
 AND EXISTS(SELECT 1 FROM dbo.TPSTSalDT d WHERE d.FTBchCode='004' AND d.FTShdDocNo=h.FTShdDocNo AND d.FTPdtStaSet='3' AND d.FTSdtStaPdt='1')
 AND EXISTS(SELECT 1 FROM dbo.TPSTSalDT d WHERE d.FTBchCode='004' AND d.FTShdDocNo=h.FTShdDocNo AND d.FTSdtStaPdt='4')
ORDER BY h.FDShdDocDate DESC;
INSERT dbo.SCStoreCloseParityCases
SELECT TOP 1 h.FTShdDocNo,'9','P004-RETURN'
FROM dbo.TPSTSalHD h WHERE h.FTBchCode='004' AND h.FTWahCode='001' AND h.FTShdDocType='9' AND h.FTShdStaPrcDoc='1' AND h.FTShdStaVatType='3'
ORDER BY h.FDShdDocDate DESC;
IF (SELECT COUNT(*) FROM dbo.SCStoreCloseParityCases)<>2 RAISERROR('Missing historical mixed or return data',16,1);
UPDATE dbo.TPSTLogInSub SET FTLogStaPrc='2' WHERE FTLogStatus='2' AND FTLogStaPrc='1';
UPDATE dbo.TSysConfig SET FTSysUsrValue=@policy WHERE FTSysCode='APdtSet' AND FTSysApp='All' AND FTSysSeq='001';
'@ @{policy=$policy})
        Copy-FixtureRows 'TPSTSalHD' @{
            FTShdDocNo='x.NewDoc';FDShdDocDate='@day';FTShdStaPrcDoc='NULL';FTShdStaPrcStk='NULL'
            FTShdStaVatUpld='NULL';FTShdDocVatFull='NULL';FTShdStaPaid="'3'";FTShdStaVatType="'3'";FTShdStaVatSend="'1'"
            FTCstCode="CASE WHEN x.Kind='1' THEN (SELECT TOP 1 FTCstCode FROM dbo.TPSTSalHD WHERE FTBchCode='004' AND FDShdDocDate=CONVERT(datetime,'20261205',112) AND ISNULL(FTShdStaPrcDoc,'')='' AND NULLIF(FTCstCode,'') IS NOT NULL ORDER BY FTShdDocNo) ELSE s.FTCstCode END"
            FTShdCstName='NULL';FTShdCstAddr='NULL'
        } $day
        Copy-FixtureRows 'TPSTSalDT' @{
            FTShdDocNo='x.NewDoc';FDShdDocDate='@day';FTSdtStaPrcStk='NULL';FTSdtStaPrcStkCrd='NULL'
        } $day
        [void](Query "UPDATE dbo.TPSTSalHD SET FTShdStaVatType='2' WHERE FTBchCode='004' AND FTShdDocNo='P004-MIXED'")
        $review=@((Query $scope @{day=$day}).Tables[0].Rows|Where-Object Reason -eq 'separate_tax_document')
        if($review.Count -ne 1){throw 'Preview must hold a separate tax document'}
        [void](Query "UPDATE dbo.TPSTSalHD SET FTShdStaVatType='3' WHERE FTBchCode='004' AND FTShdDocNo='P004-MIXED'")
        $ready=@((Query $scope @{day=$day}).Tables[0].Rows|Where-Object Reason -eq 'eligible')
        if($ready.Count -ne 2){throw 'Mixed or return document was not eligible'}
        $posted=Apply-Fixture $day
        if($posted.bills -ne 2){throw 'Mixed or return document did not post'}
        $check=Query @'
SELECT COUNT(*) AS Differences FROM (
 SELECT c.FTStkDocNo,c.FTPdtStkCode,c.FTStkType,CONVERT(decimal(19,6),c.FCStkQty) AS Qty
 FROM dbo.TCNTPdtStkCard c JOIN dbo.SCStoreCloseParityCases x ON x.NewDoc=c.FTStkDocNo
 WHERE c.FTBchCode='004' AND c.FTWahCode='001'
) a FULL OUTER JOIN (
 SELECT x.NewDoc AS FTStkDocNo,c.FTPdtStkCode,c.FTStkType,CONVERT(decimal(19,6),c.FCStkQty) AS Qty
 FROM dbo.TCNTPdtStkCard c JOIN dbo.SCStoreCloseParityCases x ON x.Original=c.FTStkDocNo
 WHERE c.FTBchCode='004' AND c.FTWahCode='001' AND
 (@policy='2' OR NOT EXISTS(
   SELECT 1 FROM dbo.TPSTSalDT d JOIN dbo.TCNTPdtSet s ON s.FTPdtCode=d.FTPdtCode AND d.FTPdtStaSet='3'
    JOIN dbo.TCNMPdt p ON p.FTPdtCode=s.FTPstCode WHERE d.FTBchCode='004' AND d.FTShdDocNo=x.Original
    AND d.FTSdtStaPdt<>'4' AND p.FTPdtStkCode=c.FTPdtStkCode))
) b ON a.FTStkDocNo=b.FTStkDocNo AND a.FTPdtStkCode=b.FTPdtStkCode AND a.FTStkType=b.FTStkType AND a.Qty=b.Qty
WHERE a.FTStkDocNo IS NULL OR b.FTStkDocNo IS NULL;

SELECT COUNT(*) AS ReceiptMismatches FROM dbo.TPSTSalHD h
JOIN dbo.SCStoreCloseParityCases x ON x.NewDoc=h.FTShdDocNo
JOIN dbo.TPSTSalHD old ON old.FTBchCode='004' AND old.FTShdDocNo=x.Original AND old.FTShdDocType=x.Kind
LEFT JOIN dbo.TCNMCst c ON c.FTCstCode=h.FTCstCode
WHERE h.FTBchCode='004' AND (h.FTShdDocVatFull<>h.FTShdDocNo OR h.FTShdStaVatType<>'3' OR h.FTShdStaVatUpld<>'1'
 OR h.FCShdGrand<>old.FCShdGrand OR h.FCShdPaid<>old.FCShdPaid OR c.FTCstCode IS NULL
 OR ISNULL(h.FTShdCstName,'')<>ISNULL(c.FTCstName,'') OR ISNULL(h.FTShdCstAddr,'')<>ISNULL(c.FTCstAddr,'')
 OR (x.Kind='1' AND h.FTCstCode<>(SELECT TOP 1 FTCstCode FROM dbo.TPSTSalHD WHERE FTBchCode='004' AND FDShdDocDate=CONVERT(datetime,'20261205',112) AND ISNULL(FTShdStaPrcDoc,'')='' AND NULLIF(FTCstCode,'') IS NOT NULL ORDER BY FTShdDocNo)));
'@ @{policy=$policy}
        if($check.Tables[0].Rows[0].Differences -ne 0 -or $check.Tables[1].Rows[0].ReceiptMismatches -ne 0){
            throw "Historical oracle mismatch for APdtSet=$policy"
        }
        Check-Replay $day $posted.cards
        ConvertTo-Json -InputObject @{test='mixed Void, kit and customer plus return';policy=$policy;result=$posted;separateFullTax='held';replay='no changes'} -Compress
        $transaction.Rollback()
        $transaction=$null
    }
} finally {
    if($transaction){try{$transaction.Rollback()}catch{}}
    $conn.Dispose()
}
