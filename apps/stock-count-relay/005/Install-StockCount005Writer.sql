-- Stockcount Connector 005 / 001 Retail, event 2026-12.
-- Install once as the AdaAcc database owner. Give the POS1 runner EXECUTE only.
CREATE PROCEDURE dbo.SCStockcount005_WriteGeneralDrafts
    @Job xml,
    @Apply bit = 0,
    @AdaOperator varchar(20) = ''
WITH EXECUTE AS OWNER
AS
BEGIN
SET ANSI_WARNINGS ON;
-- Stockcount Connector 005. Open the generated batch on POSSRV\SQLEXPRESS / AdaAcc.
-- The default runs all workbook and database checks and returns a preview.
SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ARITHABORT ON;
SET LOCK_TIMEOUT 3000;
SET DEADLOCK_PRIORITY LOW;



IF DB_NAME() <> N'AdaAcc' OR @@TRANCOUNT <> 0
   OR ISNULL(UPPER(CONVERT(varchar(128), SERVERPROPERTY('ServerName'))), '') <> 'POSSRV\SQLEXPRESS'
BEGIN
    RAISERROR('Open an independent session on POSSRV\SQLEXPRESS / AdaAcc.', 16, 1);
    RETURN;
END;

IF CONVERT(char(6), GETDATE(), 112) <> '202612'
   OR (SELECT COUNT(*) FROM dbo.TCNMComp WHERE FTCmpCode = '001' AND FTBchCode = '005' AND FCCmpVatAmt = 7) <> 1
   OR (SELECT COUNT(*) FROM dbo.TCNMWaHouse WHERE FTWahCode = '001' AND LTRIM(RTRIM(FTWahName)) = 'Retail') <> 1
   OR NOT EXISTS (SELECT 1 FROM dbo.TCNMAcPrd WHERE FTPrdCode = '001' AND FDPrdStart = CONVERT(datetime, '20260101', 112))
   OR NOT EXISTS (SELECT 1 FROM dbo.TCNTPdtChkHD WHERE FTBchCode = '005' AND FTWahCode = '001'
       AND FTIuhDocType = '1' AND FTDptCode = '001' AND FNIuhStaDocAct = 1 AND FTIuhAdjType IS NULL)
   OR NOT EXISTS (SELECT 1 FROM dbo.TSysConfig WHERE FTSysCode = 'AAlwChkSal' AND FTSysSeq = '001'
       AND FTSysApp = 'All' AND FTSysUsrValue = '0')
   OR EXISTS (SELECT 1 FROM dbo.TSysConfig WHERE FTSysCode = 'AAlwChkSal' AND ISNULL(FTSysUsrValue, '') <> '0')
   OR EXISTS (SELECT 1 FROM dbo.TSysConfig WHERE FTSysCode = 'ACostAdj')
   OR NOT EXISTS (SELECT 1 FROM dbo.TSysConfig WHERE FTSysCode = 'ADecPntSav' AND FTSysSeq = '001'
       AND FTSysApp = 'All' AND FTSysUsrValue = '2')
   OR NOT EXISTS (SELECT 1 FROM dbo.TSysAuto WHERE FTSatTblName = 'TCNTPdtChkHD'
       AND FTSatFedCode = 'FTIuhDocNo' AND FTSatStaDocType = '1' AND FTSatDefFmtAll = 'IUBCHYY-######'
       AND FTSatStaDefUsage = '1' AND FNSatFedSize = 20
       AND FTSatStaCallNew = '0' AND FTSatStaResetBill = '1' AND FTSatLastRun = '1')
BEGIN
    RAISERROR('Branch, warehouse, accounting period or count settings differ from the verified branch 005 configuration.', 16, 1);
    RETURN;
END;

IF OBJECT_ID('dbo.TCNTPdtChkHD', 'U') IS NULL OR OBJECT_ID('dbo.TCNTPdtChkDT', 'U') IS NULL
   OR NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID('dbo.TCNTPdtChkHD')
       AND name = 'PK_TCNTPdtChkHD' AND is_primary_key = 1 AND is_disabled = 0)
   OR EXISTS (SELECT 1 FROM sys.triggers WHERE parent_id IN (OBJECT_ID('dbo.TCNTPdtChkHD'), OBJECT_ID('dbo.TCNTPdtChkDT'))
       AND is_disabled = 0)
BEGIN
    RAISERROR('Cannot verify the count tables, numbering index, or trigger configuration.', 16, 1);
    RETURN;
END;

IF @Apply = 1 AND (
    ISNULL(HAS_PERMS_BY_NAME('dbo.TCNTPdtChkHD', 'OBJECT', 'VIEW DEFINITION'), 0) <> 1
    OR ISNULL(HAS_PERMS_BY_NAME('dbo.TCNTPdtChkDT', 'OBJECT', 'VIEW DEFINITION'), 0) <> 1
    OR ISNULL(HAS_PERMS_BY_NAME('dbo.TCNTPdtChkHD', 'OBJECT', 'INSERT'), 0) <> 1
    OR ISNULL(HAS_PERMS_BY_NAME('dbo.TCNTPdtChkDT', 'OBJECT', 'INSERT'), 0) <> 1
    OR @AdaOperator = '' OR NOT EXISTS (SELECT 1 FROM dbo.TSysUser WHERE FTUsrCode = @AdaOperator)
)
BEGIN
    RAISERROR('Use an authorized writer account and set the responsible operator''s existing Ada user code.', 16, 1);
    RETURN;
END;

IF OBJECT_ID('tempdb..#SC005Input') IS NOT NULL DROP TABLE #SC005Input;
IF OBJECT_ID('tempdb..#SC005Batch') IS NOT NULL DROP TABLE #SC005Batch;
IF OBJECT_ID('tempdb..#SC005Barcode') IS NOT NULL DROP TABLE #SC005Barcode;
IF OBJECT_ID('tempdb..#SC005Plan') IS NOT NULL DROP TABLE #SC005Plan;
IF OBJECT_ID('tempdb..#SC005Docs') IS NOT NULL DROP TABLE #SC005Docs;
IF OBJECT_ID('tempdb..#SC005Before') IS NOT NULL DROP TABLE #SC005Before;

CREATE TABLE #SC005Input (
    Category varchar(10) COLLATE DATABASE_DEFAULT NOT NULL, SourceRow int NOT NULL,
    LineSequence int NOT NULL, SKU varchar(20) COLLATE DATABASE_DEFAULT NOT NULL,
    Barcode varchar(25) COLLATE DATABASE_DEFAULT NOT NULL, UnitName nvarchar(50) COLLATE DATABASE_DEFAULT NOT NULL,
    Count1 decimal(20,6) NOT NULL,
    PRIMARY KEY (Category, SourceRow), UNIQUE (Category, LineSequence), UNIQUE (SKU), UNIQUE (Barcode)
);
CREATE TABLE #SC005Batch (
    Category varchar(10) COLLATE DATABASE_DEFAULT PRIMARY KEY,
    RemarkPrefix varchar(50) COLLATE DATABASE_DEFAULT NOT NULL,
    Remark varchar(200) COLLATE DATABASE_DEFAULT NOT NULL, RowTotal int NOT NULL
);

IF @Job IS NULL OR @Job.exist('/job/group') <> 1
BEGIN
    RAISERROR('Expected a stock-count job with at least one category.', 16, 1);
    RETURN;
END;

DECLARE @JobKey varchar(36), @PilotValue varchar(8), @Pilot bit, @RemarkRoot varchar(32);
SET @JobKey = @Job.value('(/job/@id)[1]', 'varchar(36)');
SET @PilotValue = @Job.value('(/job/@pilot)[1]', 'varchar(8)');
IF @JobKey IS NULL OR LEN(@JobKey) <> 36
   OR @JobKey COLLATE Latin1_General_BIN2 LIKE '%[^0-9a-f-]%'
   OR @PilotValue IS NULL OR @PilotValue NOT IN ('0', '1')
BEGIN
    RAISERROR('Missing or invalid 005 queue job ID or pilot marker.', 16, 1);
    RETURN;
END;
SET @Pilot = CONVERT(bit, @PilotValue);
IF @Apply = 1 AND @Pilot = 0 AND (
       EXISTS (SELECT 1 FROM dbo.TPSTLogIn WHERE FTLogStatus='1' AND ISNULL(FTPosCode,'')<>'')
    OR EXISTS (SELECT 1 FROM dbo.TPSTLogInSub WHERE FTLogStatus='1' AND ISNULL(FTPosCode,'')<>'')
)
BEGIN
    RAISERROR('Close all branch 005 register shifts before saving stock counts.',16,1);
    RETURN;
END;


SET @RemarkRoot = CASE WHEN @Pilot = 1 THEN 'TEST/' ELSE 'SC005/' END
                  + LEFT(REPLACE(@JobKey, '-', ''), 24) + '/';

INSERT #SC005Batch (Category, RemarkPrefix, Remark, RowTotal)
SELECT g.value('@category[1]', 'nvarchar(4000)'),
       @RemarkRoot + g.value('@category[1]', 'nvarchar(4000)') + '/',
       @RemarkRoot + g.value('@category[1]', 'nvarchar(4000)') + '/' + g.value('@digest[1]', 'nvarchar(4000)'),
       g.value('@rows[1]', 'int')
FROM @Job.nodes('/job/group') AS x(g);

INSERT #SC005Input (Category, SourceRow, LineSequence, SKU, Barcode, UnitName, Count1)
SELECT x.g.value('@category[1]', 'nvarchar(4000)'), v.r.value('@row[1]', 'int'),
       v.r.value('@seq[1]', 'int'), v.r.value('@sku[1]', 'nvarchar(4000)'),
       v.r.value('@barcode[1]', 'nvarchar(4000)'), v.r.value('@unit[1]', 'nvarchar(4000)'),
       v.r.value('@qty[1]', 'decimal(20,6)')
FROM @Job.nodes('/job/group') AS x(g) CROSS APPLY x.g.nodes('line') AS v(r);

IF (SELECT COUNT(*) FROM #SC005Batch) NOT BETWEEN 1 AND 3
   OR EXISTS (SELECT 1 FROM #SC005Batch WHERE Category NOT IN ('common', 'normal', 'pharmacy')
       OR LEN(Remark) <> LEN(RemarkPrefix) + 64
       OR RIGHT(Remark, 64) COLLATE Latin1_General_BIN2 LIKE '%[^0-9a-f]%')
   OR EXISTS (SELECT 1 FROM #SC005Input WHERE SourceRow < 3 OR LineSequence < 1 OR Count1 < 0)
   OR EXISTS (SELECT 1 FROM #SC005Batch b WHERE b.RowTotal NOT BETWEEN 1 AND 3000
       OR b.RowTotal <> (SELECT COUNT(*) FROM #SC005Input r WHERE r.Category = b.Category))
BEGIN
    RAISERROR('The workbook batch does not contain the expected complete set of validated rows.', 16, 1);
    RETURN;
END;

-- Resolve the barcode to its slot so Ada's unit, factor, and retail price stay together.
SELECT DISTINCT b.SKU, p.FTPdtCode AS MatchedSKU, p.FTPdtSUnit AS UnitCode,
       p.FCPdtSFactor AS UnitFactor, p.FCPdtRetPriS1 AS Price
INTO #SC005Barcode
FROM #SC005Input b JOIN dbo.TCNMPdt p ON p.FTPdtBarCode1 = b.Barcode
UNION
SELECT b.SKU, p.FTPdtCode, p.FTPdtMUnit, p.FCPdtMFactor, p.FCPdtRetPriM1
FROM #SC005Input b JOIN dbo.TCNMPdt p ON p.FTPdtBarCode2 = b.Barcode
UNION
SELECT b.SKU, p.FTPdtCode, p.FTPdtLUnit, p.FCPdtLFactor, p.FCPdtRetPriL1
FROM #SC005Input b JOIN dbo.TCNMPdt p ON p.FTPdtBarCode3 = b.Barcode;

SELECT b.Category, b.SourceRow, b.LineSequence, b.SKU, b.Barcode, p.FTPdtName AS ProductName,
       m.UnitCode, u.FTPunName AS UnitName, m.UnitFactor, m.Price,
       CONVERT(float, b.Count1) AS Count1,
       ROUND(CONVERT(float, b.Count1) * m.UnitFactor, 2) AS BaseCount,
       p.FTPgpChain AS ProductGroup, p.FTPdtSrn AS SerialMode,
       p.FCPdtCostAvg AS CostEx, ROUND(p.FCPdtCostAvg * 1.07, 2) AS CostIn
INTO #SC005Plan
FROM #SC005Input b
JOIN #SC005Barcode m ON m.SKU = b.SKU AND m.MatchedSKU = b.SKU
JOIN dbo.TCNMPdt p ON p.FTPdtCode = b.SKU
JOIN dbo.TCNMPdtUnit u ON u.FTPunCode = m.UnitCode AND LTRIM(RTRIM(u.FTPunName)) = b.UnitName
WHERE p.FTPdtStaActive = '1' AND p.FTPdtStkControl = '1' AND p.FTPdtSrn = '2'
  AND p.FTPdtStkCode = p.FTPdtCode AND p.FCPdtStkFac = 1
  AND p.FTPdtName IS NOT NULL AND p.FCPdtCostAvg IS NOT NULL AND m.UnitFactor > 0 AND m.Price IS NOT NULL
  AND ABS(CONVERT(float, b.Count1) * m.UnitFactor - ROUND(CONVERT(float, b.Count1) * m.UnitFactor, 2)) <= 0.0000001
  AND (SELECT COUNT(*) FROM #SC005Barcode other WHERE other.SKU = b.SKU) = 1
  AND NOT EXISTS (SELECT 1 FROM dbo.TCNMPdtBar other
      WHERE other.FTPdtBarCode = b.Barcode
        AND (ISNULL(other.FTPdtCode, '') <> b.SKU OR ISNULL(other.FTPunCode, '') <> m.UnitCode
             OR ISNULL(other.FCPdtUnitFact, -1) <> m.UnitFactor));

IF (SELECT COUNT(*) FROM #SC005Plan) <> (SELECT COUNT(*) FROM #SC005Input)
   OR EXISTS (SELECT SKU FROM #SC005Plan GROUP BY SKU HAVING COUNT(*) <> 1)
BEGIN
    SELECT b.Category, b.SourceRow, b.SKU, b.Barcode, b.UnitName,
           CASE WHEN m.MatchedSKU IS NULL THEN 'no unique native price slot'
                WHEN p.FTPdtCode IS NULL THEN 'SKU missing'
                WHEN ISNULL(p.FTPdtStaActive, '') <> '1' THEN 'inactive item'
                WHEN ISNULL(p.FTPdtStkControl, '') <> '1' THEN 'stock control off'
                WHEN ISNULL(p.FTPdtSrn, '') <> '2' THEN 'serial handling needs review'
                WHEN ISNULL(p.FTPdtStkCode, '') <> p.FTPdtCode OR ISNULL(p.FCPdtStkFac, 0) <> 1 THEN 'different stock key or factor'
                ELSE 'catalogue, precision, cost or barcode conflict' END AS ReviewReason
    FROM #SC005Input b
    LEFT JOIN dbo.TCNMPdt p ON p.FTPdtCode = b.SKU
    LEFT JOIN #SC005Barcode m ON m.SKU = b.SKU AND m.MatchedSKU = b.SKU
    WHERE (SELECT COUNT(*) FROM #SC005Plan f WHERE f.SKU = b.SKU) <> 1
    ORDER BY b.Category, b.SourceRow;
    RAISERROR('Resolve the branch catalogue exceptions before writing any draft.', 16, 1);
    RETURN;
END;

IF @Pilot = 1 AND ((SELECT COUNT(*) FROM #SC005Plan) <> 1
   OR EXISTS (SELECT 1 FROM #SC005Plan p
       LEFT JOIN dbo.TCNTPdtInWha w ON w.FTWahCode = '001' AND w.FTPdtCode = p.SKU
       WHERE p.BaseCount <> ISNULL(w.FCWahQty, 0)))
BEGIN
    RAISERROR('Choose one current Retail item with zero adjustment for the marked pilot.', 16, 1);
    RETURN;
END;

SELECT p.Category, COUNT(*) AS CountRows, SUM(CASE WHEN p.Count1 = 0 THEN 1 ELSE 0 END) AS ExplicitZeroRows,
       MIN(p.SourceRow) AS FirstSourceRow, MAX(p.SourceRow) AS LastSourceRow
FROM #SC005Plan p GROUP BY p.Category ORDER BY p.Category;
IF @Apply = 0 RETURN;

DECLARE @now datetime, @date datetime, @time varchar(8), @last int, @lockResult int, @remaining int;
DECLARE @stem varchar(14);
SET @now = GETDATE();
SET @date = DATEADD(day, DATEDIFF(day, 0, @now), 0);
SET @time = CONVERT(varchar(8), @now, 108);
SET @stem = CASE WHEN @Pilot = 1 THEN 'TEST00526-' ELSE 'IU00526-' END;

CREATE TABLE #SC005Docs (Category varchar(10) COLLATE DATABASE_DEFAULT PRIMARY KEY,
                         DocNo varchar(20) COLLATE DATABASE_DEFAULT NOT NULL UNIQUE, NewDraft bit NOT NULL);

BEGIN TRY
    BEGIN TRANSACTION;
    EXEC @lockResult = sys.sp_getapplock @Resource = 'SCStockcount005:2026-12',
        @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0;
    IF @lockResult < 0 RAISERROR('Another branch 005 stock-count batch is active.', 16, 1);

    IF EXISTS (SELECT b.Category FROM #SC005Batch b JOIN dbo.TCNTPdtChkHD h
       ON h.FTIuhRmk LIKE b.RemarkPrefix + '%' AND h.FTBchCode = '005' AND h.FTWahCode = '001'
       GROUP BY b.Category HAVING COUNT(*) > 1)
       OR EXISTS (SELECT 1 FROM #SC005Batch b JOIN dbo.TCNTPdtChkHD h
       ON h.FTIuhRmk LIKE b.RemarkPrefix + '%' AND h.FTBchCode = '005' AND h.FTWahCode = '001'
       WHERE h.FTIuhRmk <> b.Remark OR ISNULL(h.FTIuhDocType, '') <> '1'
           OR ISNULL(h.FTIuhStaDoc, '') <> '1' OR h.FTIuhStaPrcDoc IS NOT NULL
           OR ISNULL(LTRIM(RTRIM(h.FTIuhApvCode)), '') <> '')
       RAISERROR('A draft already exists for this count period with changed input or status.', 16, 1);

    INSERT #SC005Docs
    SELECT b.Category, h.FTIuhDocNo, 0
    FROM #SC005Batch b JOIN dbo.TCNTPdtChkHD h
      ON h.FTIuhRmk = b.Remark AND h.FTBchCode = '005' AND h.FTWahCode = '001';
    IF EXISTS (SELECT 1 FROM #SC005Docs WHERE DocNo NOT BETWEEN @stem + '000000' AND @stem + '999999')
        RAISERROR('Existing draft number does not match the requested test or normal range.', 16, 1);
    SELECT @remaining = COUNT(*) FROM #SC005Batch b WHERE NOT EXISTS (SELECT 1 FROM #SC005Docs d WHERE d.Category = b.Category);

    SELECT p.SKU, w.FCWahQty AS WarehouseQty, wb.FCWahQty AS BranchQty
    INTO #SC005Before
    FROM #SC005Plan p
    LEFT JOIN dbo.TCNTPdtInWha w ON w.FTWahCode = '001' AND w.FTPdtCode = p.SKU
    LEFT JOIN dbo.TCNTPdtInWhaBch wb ON wb.FTWahCode = '001' AND wb.FTPdtCode = p.SKU AND wb.FTBchCode = '005';
    IF (SELECT COUNT(*) FROM #SC005Before) <> (SELECT COUNT(*) FROM #SC005Plan)
        RAISERROR('Unexpected duplicate warehouse balance rows.', 16, 1);

    IF @Pilot = 1 AND EXISTS (SELECT 1 FROM #SC005Plan p
         JOIN #SC005Before w ON w.SKU = p.SKU WHERE p.BaseCount <> ISNULL(w.WarehouseQty, 0))
        RAISERROR('Pilot baseline moved after Preview. No draft was saved.', 16, 1);

    IF @remaining > 0
    BEGIN
        SELECT @last = ISNULL(MAX(CONVERT(int, CASE WHEN RIGHT(FTIuhDocNo, 6) NOT LIKE '%[^0-9]%'
                      AND LEN(FTIuhDocNo) = LEN(@stem) + 6 THEN RIGHT(FTIuhDocNo, 6) END)), 0)
        FROM dbo.TCNTPdtChkHD WITH (UPDLOCK, HOLDLOCK, INDEX(PK_TCNTPdtChkHD))
        WHERE FTIuhDocNo BETWEEN @stem + '000000' AND @stem + '999999';
        IF @last + @remaining > 999999 RAISERROR('The branch count document number range is exhausted.', 16, 1);

        INSERT #SC005Docs
        SELECT b.Category, @stem + RIGHT('000000' + CONVERT(varchar(10), @last +
               ROW_NUMBER() OVER (ORDER BY CASE b.Category WHEN 'normal' THEN 1 WHEN 'pharmacy' THEN 2 ELSE 3 END)), 6), 1
        FROM #SC005Batch b WHERE NOT EXISTS (SELECT 1 FROM #SC005Docs d WHERE d.Category = b.Category);

        INSERT dbo.TCNTPdtChkHD (
            FTBchCode, FTIuhDocNo, FTIuhDocType, FTIuhAdjType, FDIuhDocDate, FTIuhDocTime, FTDptCode,
            FTUsrCode, FTIuhApvCode, FTWahCode, FTIuhStaDoc, FTIuhStaPrcDoc, FNIuhStaDocAct, FTIuhRmk,
            FDDateIns, FTTimeIns, FTWhoIns, FDDateUpd, FTTimeUpd, FTWhoUpd
        )
        SELECT '005', d.DocNo, '1', NULL, @date, @time, '001', @AdaOperator, NULL, '001', '1', NULL, 1, b.Remark,
               @now, @time, 'SCStockcount005', @now, @time, 'SCStockcount005'
        FROM #SC005Docs d JOIN #SC005Batch b ON b.Category = d.Category WHERE d.NewDraft = 1;
        IF @@ROWCOUNT <> @remaining RAISERROR('Draft header write differs from the planned batch.', 16, 1);

        INSERT dbo.TCNTPdtChkDT (
            FTBchCode, FTIuhDocNo, FTIuhDocType, FNIudSeqNo, FTIudBarCode, FTPdtCode, FTPdtName, FTPunCode,
            FTPunName, FTWahCode, FDIuhDocDate, FTIudStkCode, FCIudStkFac, FTPgpChain, FTSrnCode,
            FCIudUnitC1, FCIudUnitC2, FCIudUnitFact, FCIudQtyC1, FCIudQtyC2, FCIudWahQty,
            FCIudQtyDiff, FCIudQtyBal, FCIudSetPrice, FCIudCostIn, FCIudCostEx,
            FDDateIns, FTTimeIns, FTWhoIns, FDDateUpd, FTTimeUpd, FTWhoUpd
        )
        SELECT '005', d.DocNo, '1', p.LineSequence,
               p.Barcode, p.SKU, p.ProductName, p.UnitCode, p.UnitName, '001', @date, p.SKU, 1,
               p.ProductGroup, p.SerialMode, p.Count1, 0, p.UnitFactor, p.BaseCount, 0,
               ISNULL(w.WarehouseQty, 0), p.BaseCount - ISNULL(w.WarehouseQty, 0), p.BaseCount,
               p.Price, p.CostIn, p.CostEx, @now, @time, 'SCStockcount005', @now, @time, 'SCStockcount005'
        FROM #SC005Plan p JOIN #SC005Docs d ON d.Category = p.Category AND d.NewDraft = 1
        JOIN #SC005Before w ON w.SKU = p.SKU;
    END;

    IF EXISTS (SELECT 1 FROM #SC005Docs d WHERE NOT EXISTS (SELECT 1 FROM dbo.TCNTPdtChkHD h
           WHERE h.FTIuhDocNo = d.DocNo AND h.FTBchCode = '005' AND h.FTWahCode = '001' AND h.FTIuhDocType = '1'
               AND h.FTIuhStaDoc = '1' AND h.FTIuhStaPrcDoc IS NULL AND ISNULL(LTRIM(RTRIM(h.FTIuhApvCode)), '') = ''))
        OR EXISTS (SELECT 1 FROM #SC005Docs d JOIN #SC005Batch b ON b.Category = d.Category
           WHERE b.RowTotal <> (SELECT COUNT(*) FROM dbo.TCNTPdtChkDT a WHERE a.FTIuhDocNo = d.DocNo))
        OR EXISTS (SELECT 1 FROM #SC005Plan p JOIN #SC005Docs d ON d.Category = p.Category
           WHERE NOT EXISTS (SELECT 1 FROM dbo.TCNTPdtChkDT a WHERE a.FTIuhDocNo = d.DocNo AND a.FTBchCode = '005'
             AND a.FTWahCode = '001' AND a.FTIuhDocType = '1' AND a.FTPdtCode = p.SKU AND a.FTIudBarCode = p.Barcode
             AND a.FNIudSeqNo = p.LineSequence AND a.FTPunCode = p.UnitCode AND a.FCIudUnitFact = p.UnitFactor
             AND a.FCIudUnitC1 = p.Count1 AND a.FCIudQtyC1 = p.BaseCount))
        RAISERROR('Readback differs from the unapproved draft plan.', 16, 1);

    IF EXISTS (SELECT 1 FROM dbo.TCNTPdtStkCard a JOIN #SC005Docs d ON d.DocNo = a.FTStkDocNo)
       OR EXISTS (SELECT 1 FROM dbo.TCNTPdtStkCardBch a JOIN #SC005Docs d ON d.DocNo = a.FTStkDocNo)
       OR EXISTS (SELECT 1 FROM dbo.TCNTPdtChkSN a JOIN #SC005Docs d ON d.DocNo = a.FTIuhDocNo)
       RAISERROR('The draft unexpectedly has stock movements or serial records.', 16, 1);

    IF EXISTS (
        SELECT SKU, WarehouseQty, BranchQty FROM #SC005Before
        EXCEPT
        SELECT p.SKU, w.FCWahQty, wb.FCWahQty FROM #SC005Plan p
        LEFT JOIN dbo.TCNTPdtInWha w ON w.FTWahCode = '001' AND w.FTPdtCode = p.SKU
        LEFT JOIN dbo.TCNTPdtInWhaBch wb ON wb.FTWahCode = '001' AND wb.FTPdtCode = p.SKU AND wb.FTBchCode = '005'
    )
    RAISERROR('Warehouse balances changed during the write window. No new drafts committed.', 16, 1);

    COMMIT TRANSACTION;
    SELECT CASE WHEN d.NewDraft = 1 THEN 'SAVED' ELSE 'REPLAYED' END AS Result,
           d.Category, d.DocNo, b.RowTotal, '005' AS BranchCode, '001' AS WarehouseCode, 0 AS Approved
    FROM #SC005Docs d JOIN #SC005Batch b ON b.Category = d.Category ORDER BY d.Category;
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    DECLARE @message nvarchar(2048);
    SET @message = ERROR_MESSAGE();
    RAISERROR('%s', 16, 1, @message);
END CATCH;
END;
