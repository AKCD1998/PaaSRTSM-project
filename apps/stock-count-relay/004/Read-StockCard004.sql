DECLARE @capturedUtc varchar(34) = CONVERT(varchar(33), SYSUTCDATETIME(), 126) + 'Z';

WITH sourceRows AS (
    SELECT NULLIF(RTRIM(c.FTPdtStkCode), '') AS stockCode,
           LTRIM(RTRIM(c.FTStkType)) AS movementType,
           c.FCStkQty AS sourceQuantity,
           -- AdaAcc stores float. Preserve decimal arithmetic, and reject values
           -- that cannot make an exact round trip through this decimal scale.
           CONVERT(decimal(28,10), CASE WHEN ABS(c.FCStkQty) < 1000000000000 THEN c.FCStkQty END) AS exactQuantity
    FROM dbo.TCNTPdtStkCard AS c
    WHERE c.FTBchCode = @branch AND c.FTWahCode = @warehouse
      AND c.FDStkDate >= @periodStart AND c.FDStkDate < @periodEnd
), signedRows AS (
    SELECT stockCode,
           CASE WHEN CONVERT(float, exactQuantity) = sourceQuantity THEN
               CASE movementType
                   WHEN '0' THEN exactQuantity
                   WHEN '1' THEN exactQuantity
                   WHEN '2' THEN -exactQuantity
                   WHEN '3' THEN -exactQuantity
                   WHEN '4' THEN exactQuantity
                   WHEN '5' THEN exactQuantity
               END
           END AS signedQuantity
    FROM sourceRows
), ledger AS (
    SELECT stockCode, COUNT_BIG(*) AS sourceRows,
           COUNT_BIG(*) - COUNT_BIG(signedQuantity) AS unknownMovementCount,
           SUM(signedQuantity) AS total
    FROM signedRows
    GROUP BY stockCode
)
SELECT @capturedUtc AS capturedUtc, l.sourceRows, l.stockCode,
       NULLIF(RTRIM(p.FTPdtCode), '') AS productCode,
       COALESCE(NULLIF(RTRIM(p.FTPdtBarCode1), ''), NULLIF(RTRIM(p.FTPdtBarCode2), ''),
                NULLIF(RTRIM(p.FTPdtBarCode3), '')) AS barcode,
       COALESCE(NULLIF(RTRIM(CONVERT(nvarchar(255), p.FTPdtName)), ''),
                NULLIF(RTRIM(p.FTPdtNameOth), '')) AS name,
       NULLIF(RTRIM(CONVERT(nvarchar(255), u.FTPunName)), '') AS unit,
       NULLIF(RTRIM(CONVERT(nvarchar(255), t.FTPtyName)), '') AS category,
       NULLIF(RTRIM(CONVERT(nvarchar(255), sc.FTSclName)), '') AS subtype,
       CASE WHEN l.unknownMovementCount = 0 THEN CONVERT(varchar(50), l.total) END AS quantity,
       l.unknownMovementCount
-- The final LEFT JOIN preserves the SQL read time even for an empty month.
FROM (SELECT 1 AS marker) AS captured
LEFT JOIN ledger AS l ON 1 = 1
LEFT JOIN dbo.TCNMPdt AS canonical
    ON canonical.FTPdtCode = l.stockCode AND canonical.FTPdtStkCode = l.stockCode
OUTER APPLY (
    SELECT CASE WHEN COUNT_BIG(*) = 1 THEN MIN(candidate.FTPdtCode) END AS productCode
    FROM dbo.TCNMPdt AS candidate
    WHERE canonical.FTPdtCode IS NULL AND candidate.FTPdtStkCode = l.stockCode
) AS alternative
LEFT JOIN dbo.TCNMPdt AS p ON p.FTPdtCode = COALESCE(canonical.FTPdtCode, alternative.productCode)
LEFT JOIN dbo.TCNMPdtUnit AS u ON u.FTPunCode =
    COALESCE(NULLIF(RTRIM(p.FTPdtSUnit), ''), NULLIF(RTRIM(p.FTPdtMUnit), ''), NULLIF(RTRIM(p.FTPdtLUnit), ''))
LEFT JOIN dbo.TCNMPdtType AS t ON t.FTPtyCode = NULLIF(RTRIM(p.FTPtyCode), '')
LEFT JOIN dbo.TCNMPdtSubClass AS sc ON sc.FTSclCode = NULLIF(RTRIM(p.FTSclCode), '')
ORDER BY l.stockCode;
