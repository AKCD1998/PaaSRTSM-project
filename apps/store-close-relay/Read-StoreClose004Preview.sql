SET NOCOUNT ON;
SET LOCK_TIMEOUT 2000;

WITH registerBills AS (
    /* REGISTER_READS */
), pendingUploads AS (
    SELECT h.FTPosCode,h.FTLogCode FROM registerBills h
    WHERE h.FTBchCode='004' AND h.FDShdDocDate>=@Day AND h.FDShdDocDate<DATEADD(day,1,@Day)
      AND h.FTShdStaPaid='3' AND h.FTShdStaDoc='1'
      AND NOT EXISTS (SELECT 1 FROM dbo.TPSTSalHD m
        WHERE m.FTBchCode=h.FTBchCode AND m.FTShdDocNo=h.FTShdDocNo AND m.FTShdDocType=h.FTShdDocType)
)
SELECT COUNT(*) AS ActiveDocuments,
       COUNT(CASE WHEN FTShdStaPrcStk='1' THEN 1 END) AS MarkedDocuments,
       (SELECT COUNT(*) FROM dbo.TPSTSalHD_B
        WHERE FTBchCode='004' AND FDShdDocDate>=@Day AND FDShdDocDate<DATEADD(day,1,@Day)) AS BufferedDocuments,
       (SELECT COUNT(*) FROM pendingUploads) AS RegisterBillsAwaitingUpload,
       (SELECT COUNT(*) FROM pendingUploads h
        WHERE NOT EXISTS (SELECT 1 FROM dbo.TPSTLogInSub l
          WHERE l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
            AND l.FTLogStatus='2' AND l.FTLogStaPrc='1')) AS RegisterBillsNotReady,
       (SELECT COUNT(*) FROM pendingUploads h
        WHERE EXISTS (SELECT 1 FROM dbo.TPSTLogInSub l
          WHERE l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
            AND l.FTLogStatus='1' AND l.FTLogStaPrc='1')
        AND NOT EXISTS (SELECT 1 FROM dbo.TPSTLogInSub l
          WHERE l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
            AND l.FTLogStatus='2' AND l.FTLogStaPrc='1')) AS RegisterBillsOpenShift,
       (SELECT COUNT(*) FROM (
           SELECT 1 AS present FROM dbo.TPSTSalHD
             WHERE FTBchCode='004' AND FDShdDocDate>=@OtherDay AND FDShdDocDate<DATEADD(day,1,@OtherDay)
           UNION ALL
           SELECT 1 FROM dbo.TPSTSalHD_B
             WHERE FTBchCode='004' AND FDShdDocDate>=@OtherDay AND FDShdDocDate<DATEADD(day,1,@OtherDay)
           UNION ALL
           SELECT 1 FROM registerBills
             WHERE FTBchCode='004' AND FDShdDocDate>=@OtherDay AND FDShdDocDate<DATEADD(day,1,@OtherDay)
       ) alternateRows) AS AlternateDateRows
FROM dbo.TPSTSalHD
WHERE FTBchCode='004' AND FTShdDocType IN ('1','9') AND FTShdStaDoc='1'
  AND FDShdDocDate>=@Day AND FDShdDocDate<DATEADD(day,1,@Day);
