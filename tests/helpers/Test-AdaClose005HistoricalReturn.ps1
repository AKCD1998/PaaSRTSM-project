[CmdletBinding()]
param([switch]$WithObservedSales)

$ErrorActionPreference='Stop'
$connection=[Data.SqlClient.SqlConnection]::new(
    'Server=(localdb)\SCStoreClose005Verify;Database=AdaAccClose005Verify;Integrated Security=True;Connect Timeout=8'
)
try {
    $connection.Open()
    $command=$connection.CreateCommand()
    $command.CommandText="SELECT CONVERT(int,SERVERPROPERTY('IsLocalDB')) WHERE DB_NAME()='AdaAccClose005Verify'"
    if ([int]$command.ExecuteScalar() -ne 1) { throw 'This test requires the isolated 005 restore.' }
    $transaction=$connection.BeginTransaction()
    try {
        $command.Transaction=$transaction
        $command.CommandTimeout=100
        $day=if ($WithObservedSales) {[datetime]::new(2026,12,4)} else {[datetime]::new(2026,12,2)}
        $command.CommandText='CREATE TABLE #ReturnFixtureSettings (RunDay datetime NOT NULL)'
        [void]$command.ExecuteNonQuery()
        $command.CommandText='INSERT #ReturnFixtureSettings(RunDay) VALUES(@RunDay)'
        $command.Parameters.Add('@RunDay',[Data.SqlDbType]::DateTime).Value=$day
        [void]$command.ExecuteNonQuery()
        $command.Parameters.Clear()
        # Use the authentic posted return and Stock Card as expected output. Reconstruct
        # the prior state only inside this transaction and always roll it back.
        $command.CommandText=@'
SET NOCOUNT ON;
DECLARE @day datetime=CONVERT(datetime,'20261202',112),@doc varchar(30);
DECLARE @RunDay datetime;
SELECT @RunDay=RunDay FROM #ReturnFixtureSettings;
SELECT TOP 1 @doc=h.FTShdDocNo FROM dbo.TPSTSalHD h
WHERE h.FDShdDocDate=@day AND h.FTBchCode='005' AND h.FTWahCode='001' AND h.FTShdDocType='9'
  AND h.FTShdStaPaid='3' AND h.FTShdStaDoc='1' AND h.FTShdStaPrcStk='1' AND h.FTShdDocVatFull=h.FTShdDocNo
  AND EXISTS(SELECT 1 FROM dbo.TCNTPdtStkCard c WHERE c.FTBchCode='005' AND c.FTWahCode='001'
       AND c.FTStkDocNo=h.FTShdDocNo AND c.FTStkType='4' AND c.FDStkDate=@day)
ORDER BY h.FTShdDocNo;
IF @doc IS NULL RAISERROR('No original posted return at the fixture date.',16,1);

SELECT FTStkDocNo,FTPdtStkCode,FTStkType,FCStkQty INTO #ReturnOracle
FROM dbo.TCNTPdtStkCard WHERE FTStkDocNo=@doc AND FTBchCode='005' AND FTWahCode='001' AND FTStkType='4';
SELECT c.FTPdtStkCode, SUM(c.FCStkQty) AS Qty INTO #Rewind
FROM #ReturnOracle c GROUP BY c.FTPdtStkCode;
IF EXISTS (SELECT r.FTPdtStkCode FROM #Rewind r LEFT JOIN dbo.TCNTPdtInWha w
    ON w.FTPtdStkCode=r.FTPdtStkCode AND w.FTWahCode='001'
    GROUP BY r.FTPdtStkCode HAVING COUNT(w.FTPtdStkCode)<>1)
  RAISERROR('The return fixture needs one warehouse balance per SKU.',16,1);
IF @RunDay<>@day AND (SELECT COUNT(*) FROM dbo.TPSTSalHD WHERE FDShdDocDate=@RunDay AND FTBchCode='005'
 AND FTShdDocType='1' AND FTShdStaDoc='1' AND ISNULL(FTShdStaPrcStk,'')='')<>31
  RAISERROR('Mixed fixture expects the 31 unposted original sales.',16,1);
SELECT w.FTPtdStkCode,w.FCWahQty-ISNULL(q.Qty,0) AS FCWahQty INTO #ReturnWarehouseOracle FROM dbo.TCNTPdtInWha w
 JOIN #Rewind r ON r.FTPdtStkCode=w.FTPtdStkCode
 OUTER APPLY (SELECT SUM(d.FCSdtQtyAll) AS Qty FROM dbo.TPSTSalDT d
  WHERE @RunDay<>@day AND d.FDShdDocDate=@RunDay AND d.FTShdDocType='1' AND ISNULL(d.FTSdtStaPrcStk,'')=''
  AND d.FTBchCode='005' AND d.FTSdtStkCode=r.FTPdtStkCode) q
 WHERE w.FTWahCode='001';
SELECT FTShdDocNo,FTShdStaPrcStk,FTShdStaVatUpld,FTShdStaVatType,FTShdDocVatFull,FCShdGrand,FCShdPaid,
 FTCstCode,FTShdCstName,FTShdCstAddr INTO #ReturnHeaderOracle
FROM dbo.TPSTSalHD WHERE FTShdDocNo=@doc AND FTBchCode='005' AND FTShdDocType='9';
UPDATE w SET FCWahQty=FCWahQty-r.Qty FROM dbo.TCNTPdtInWha w
JOIN #Rewind r ON r.FTPdtStkCode=w.FTPtdStkCode WHERE w.FTWahCode='001';
DELETE dbo.TCNTPdtStkCard WHERE FTStkDocNo=@doc AND FTBchCode='005' AND FTWahCode='001' AND FTStkType='4';
UPDATE dbo.TPSTSalHD SET FDShdDocDate=@RunDay, FTShdStaPrcDoc=NULL,FTShdStaPrcStk=NULL,FTShdStaVatUpld=NULL,FTShdDocVatFull=NULL
WHERE FTShdDocNo=@doc AND FTBchCode='005' AND FTShdDocType='9';
UPDATE dbo.TPSTSalDT SET FDShdDocDate=@RunDay, FTSdtStaPrcStk=NULL,FTSdtStaPrcStkCrd=NULL
WHERE FTShdDocNo=@doc AND FTBchCode='005' AND FTShdDocType='9';
'@
        [void]$command.ExecuteNonQuery()
        $command.CommandText=[IO.File]::ReadAllText((Join-Path $PSScriptRoot '../../apps/store-close-relay/Close-Store005-ObservedSales.sql'))
        $command.Parameters.Add('@Day',[Data.SqlDbType]::DateTime).Value=$day
        $command.Parameters.Add('@Operator',[Data.SqlDbType]::VarChar,100).Value='dao1'
        $command.Parameters.Add('@WorkName',[Data.SqlDbType]::VarChar,50).Value='CL005RETURNFIXTURE'
        $runOut=New-Object Data.DataTable
        $runOut.Load($command.ExecuteReader())
        $expectedBills=if($WithObservedSales){32}else{1}
        if ($runOut.Rows.Count -ne 1 -or $runOut.Rows[0].BillCount -ne $expectedBills) {
            throw 'Unexpected document count in return verification.'
        }
        $command.Parameters.Clear()
        $command.CommandText=@'
IF EXISTS(SELECT * FROM #ReturnOracle EXCEPT
   SELECT c.FTStkDocNo,c.FTPdtStkCode,c.FTStkType,c.FCStkQty FROM dbo.TCNTPdtStkCard c
   JOIN #ReturnHeaderOracle h ON h.FTShdDocNo=c.FTStkDocNo WHERE c.FTBchCode='005' AND c.FTWahCode='001')
OR EXISTS(SELECT * FROM #ReturnWarehouseOracle EXCEPT
   SELECT FTPtdStkCode,FCWahQty FROM dbo.TCNTPdtInWha WHERE FTWahCode='001')
OR EXISTS(SELECT * FROM #ReturnHeaderOracle EXCEPT
   SELECT FTShdDocNo,FTShdStaPrcStk,FTShdStaVatUpld,FTShdStaVatType,FTShdDocVatFull,FCShdGrand,FCShdPaid,
      FTCstCode,FTShdCstName,FTShdCstAddr
   FROM dbo.TPSTSalHD WHERE FTBchCode='005' AND FTShdDocType='9')
 RAISERROR('Return result differs from the original posted document.',16,1);
SELECT (SELECT COUNT(*) FROM #ReturnHeaderOracle) AS ReturnBills,
 (SELECT COUNT(*) FROM #ReturnOracle) AS OriginalMatchingCardRows,
 (SELECT COUNT(*) FROM #ReturnWarehouseOracle) AS MatchingWarehouseBalances;
'@
        $report=New-Object Data.DataTable
        $report.Load($command.ExecuteReader())
        $report | Select-Object ReturnBills,OriginalMatchingCardRows,MatchingWarehouseBalances | ConvertTo-Json -Compress
    } finally {
        if ($transaction.Connection) { $transaction.Rollback() }
    }
} finally { $connection.Dispose() }
