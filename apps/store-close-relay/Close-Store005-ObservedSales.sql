SET NOCOUNT ON;
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;

-- @Day, @Operator, and @WorkName are typed SqlCommand parameters.
-- This route is scoped to ordinary paid simplified sale/return receipts in 005/001.
DECLARE @branch varchar(3), @startTime datetime, @dayText varchar(10), @time varchar(10);
DECLARE @rc int, @pos varchar(3), @sql nvarchar(max), @doc varchar(30), @kind varchar(1), @skipped int;
DECLARE @clearStage nvarchar(max);
SET @clearStage=N'
  DELETE dbo.TCNTmpPrcStkCard WHERE FTComName=@name;
  DELETE dbo.TCNTmpPrcSrnCard WHERE FTComName=@name;
  DELETE dbo.TCNTmpPrcDiffInwha WHERE FTComName=@name;
  DELETE dbo.TCNTmpPrcDiffStkCrd WHERE FTComName=@name;';
SELECT @branch='005', @startTime=GETDATE(), @dayText=CONVERT(varchar(10),@Day,111);
SELECT @time=CONVERT(varchar(8),@startTime,108);

BEGIN TRY
  BEGIN TRANSACTION;
  EXEC @rc=sys.sp_getapplock @Resource='SC_StoreClose_005', @LockMode='Exclusive',
    @LockOwner='Transaction', @LockTimeout=0;
  IF @rc < 0 RAISERROR('Another branch 005 close is running.',16,1);
  IF EXISTS (SELECT 1 FROM dbo.TCNTLockDoc WITH(UPDLOCK,HOLDLOCK)
             WHERE FTLokDocNo='PA' AND FTLokDocType='0' AND FTLokModule='Process All Document')
    RAISERROR('Ada already has a Process All lock.',16,1);
  IF @branch='001' AND EXISTS (SELECT 1 FROM dbo.TPSTLogInSub WITH(UPDLOCK,HOLDLOCK)
      WHERE FTPosCode IN ('001','002') AND FTLogStatus='1' AND FTLogStaPrc='1')
    RAISERROR('Branch 001 requires all shifts to be closed.',16,1);
  INSERT dbo.TCNTLockDoc
    (FTLokDocNo,FTLokDocType,FTLokModule,FTUsrCode,FTLokHwName,FDLokDate,FTLokTblName,FTLokAppName)
    VALUES ('PA','0','Process All Document',@Operator,@WorkName,@startTime,'','AdaPos');

  IF EXISTS (SELECT 1 FROM dbo.TPSTSalHD_B WHERE FTBchCode=@branch)
    RAISERROR('Central backup buffer is populated; this path has no parity for it.',16,1);
  IF EXISTS (SELECT 1 FROM dbo.TPSTLogInSub WHERE FTLogStatus='2' AND FTLogStaPrc='1'
             AND FTPosCode NOT IN ('001','002'))
    RAISERROR('Unverified POS upload source.',16,1);
  SELECT DISTINCT FTPosCode,FTLogCode INTO #ReadyShifts FROM dbo.TPSTLogInSub WITH(UPDLOCK)
    WHERE FTLogStatus='2' AND FTLogStaPrc='1' AND FTPosCode IN ('001','002');
  SELECT FTBchCode,FDShdDocDate,FTPosCode,FTLogCode,FTShdDocNo,FTShdDocType,FTShdStaPaid,FTShdStaDoc
    INTO #RegisterBills FROM dbo.TSHD001
    UNION ALL
    SELECT FTBchCode,FDShdDocDate,FTPosCode,FTLogCode,FTShdDocNo,FTShdDocType,FTShdStaPaid,FTShdStaDoc FROM dbo.TSHD002;
  IF EXISTS (
    SELECT 1 FROM #RegisterBills h JOIN #ReadyShifts l ON l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
    WHERE ISNULL(h.FTBchCode,'')<>@branch OR h.FDShdDocDate IS NULL OR h.FDShdDocDate<>@Day
  ) RAISERROR('Pending upload is outside the tested branch or day.',16,1);
  SELECT CASE WHEN EXISTS (SELECT 1 FROM #ReadyShifts s WHERE s.FTPosCode=h.FTPosCode AND s.FTLogCode=h.FTLogCode) THEN 2
              WHEN EXISTS (SELECT 1 FROM dbo.TPSTLogInSub s WHERE s.FTPosCode=h.FTPosCode AND s.FTLogCode=h.FTLogCode
                   AND s.FTLogStatus='1' AND s.FTLogStaPrc='1') THEN 1
              ELSE 0 END AS ShiftState
    INTO #PendingRegister FROM #RegisterBills h
    WHERE h.FTBchCode=@branch AND h.FDShdDocDate>=@Day AND h.FDShdDocDate<DATEADD(day,1,@Day)
      AND h.FTShdStaPaid='3' AND h.FTShdStaDoc='1'
      AND NOT EXISTS (SELECT 1 FROM dbo.TPSTSalHD m
        WHERE m.FTBchCode=h.FTBchCode AND m.FTShdDocNo=h.FTShdDocNo AND m.FTShdDocType=h.FTShdDocType);
  IF EXISTS (SELECT 1 FROM #PendingRegister WHERE ShiftState=0)
    RAISERROR('A paid register bill has an unrecognized upload status.',16,1);
  SELECT @skipped=COUNT(*) FROM #PendingRegister WHERE ShiftState=1;
  IF NOT EXISTS (SELECT 1 FROM #PendingRegister WHERE ShiftState=2)
     AND NOT EXISTS (SELECT 1 FROM dbo.TPSTSalHD
       WHERE FDShdDocDate>=@Day AND FDShdDocDate<DATEADD(day,1,@Day) AND FTShdStaDoc='1'
         AND (ISNULL(FTShdStaPrcDoc,'')='' OR ISNULL(FTShdStaVatUpld,'')=''))
  BEGIN
    DELETE dbo.TCNTLockDoc WHERE FTLokDocNo='PA' AND FTLokDocType='0' AND FTLokHwName=@WorkName;
    COMMIT TRANSACTION;
    SELECT 0 AS BillCount,0 AS CardCount,0 AS WarehouseCodes,@skipped AS SkippedRegisterBills;
    RETURN;
  END;

  -- Ada's daily processing imports the completed uploads for the two registers.
  SELECT DISTINCT h.FTPosCode,h.FTShdDocNo INTO #ReadyRegisterBills FROM #RegisterBills h
    JOIN #ReadyShifts l ON l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode;
  UPDATE dbo.TPSTLogIn SET FTLogStatus='2',FTLogStaPrc='2'
  WHERE (FTPosCode='' OR FTPosCode IS NULL) AND FTUsrCode<>'';
  SET @pos='001';
  WHILE @pos IS NOT NULL
  BEGIN
    -- @pos is selected from the two installed table suffixes below.
    SET @sql=N'
      INSERT dbo.TPSTSalDT SELECT src.* FROM dbo.TSDT'+@pos+N' src
       JOIN dbo.TSHD'+@pos+N' hd ON src.FTShdDocNo=hd.FTShdDocNo
       JOIN #ReadyShifts ls ON hd.FTPosCode=ls.FTPosCode AND hd.FTLogCode=ls.FTLogCode
       WHERE ls.FTPosCode=@pos AND hd.FTShdStaDoc=''1'';
      INSERT dbo.TPSTSalRC SELECT src.* FROM dbo.TSRC'+@pos+N' src
       JOIN dbo.TSHD'+@pos+N' hd ON src.FTShdDocNo=hd.FTShdDocNo
       JOIN #ReadyShifts ls ON hd.FTPosCode=ls.FTPosCode AND hd.FTLogCode=ls.FTLogCode
       WHERE ls.FTPosCode=@pos AND hd.FTShdStaDoc=''1'';
      INSERT dbo.TPSTSalPD SELECT src.* FROM dbo.TSPD'+@pos+N' src
       JOIN dbo.TSHD'+@pos+N' hd ON src.FTShdDocNo=hd.FTShdDocNo
       JOIN #ReadyShifts ls ON hd.FTPosCode=ls.FTPosCode AND hd.FTLogCode=ls.FTLogCode
       WHERE ls.FTPosCode=@pos AND hd.FTShdStaDoc=''1'';
      INSERT dbo.TPSTSalHD SELECT hd.* FROM dbo.TSHD'+@pos+N' hd
       JOIN #ReadyShifts ls ON hd.FTPosCode=ls.FTPosCode AND hd.FTLogCode=ls.FTLogCode
       WHERE ls.FTPosCode=@pos AND hd.FTShdStaDoc=''1'';
      INSERT dbo.TPSTVoidDT SELECT src.* FROM dbo.TSVT'+@pos+N' src
       JOIN dbo.TSHD'+@pos+N' hd ON src.FTShdDocNo=hd.FTShdDocNo
       JOIN #ReadyShifts ls ON hd.FTPosCode=ls.FTPosCode AND hd.FTLogCode=ls.FTLogCode
       WHERE ls.FTPosCode=@pos;
      UPDATE l SET FTLogStaPrc=''2'',FDDateUpd=@Day,FTTimeUpd=@time,FTWhoUpd=@Operator
       FROM dbo.TPSTLogIn l JOIN #ReadyShifts s ON l.FTPosCode=s.FTPosCode AND l.FTLogCode=s.FTLogCode
       WHERE l.FTLogStatus=''2'' AND l.FTLogStaPrc=''1'' AND l.FTPosCode=@pos;
      UPDATE l SET FTLogStaPrc=''2'',FDDateUpd=@Day,FTTimeUpd=@time,FTWhoUpd=@Operator
       FROM dbo.TPSTLogInSub l JOIN #ReadyShifts s ON l.FTPosCode=s.FTPosCode AND l.FTLogCode=s.FTLogCode
       WHERE l.FTLogStatus=''2'' AND l.FTLogStaPrc=''1'' AND l.FTPosCode=@pos;
      DELETE src FROM dbo.TSDT'+@pos+N' src JOIN dbo.TPSTSalDT org ON src.FTShdDocNo=org.FTShdDocNo
       JOIN #ReadyRegisterBills r ON r.FTShdDocNo=src.FTShdDocNo AND r.FTPosCode=@pos;
      DELETE src FROM dbo.TSRC'+@pos+N' src JOIN dbo.TPSTSalRC org ON src.FTShdDocNo=org.FTShdDocNo
       JOIN #ReadyRegisterBills r ON r.FTShdDocNo=src.FTShdDocNo AND r.FTPosCode=@pos;
      DELETE src FROM dbo.TSPD'+@pos+N' src JOIN dbo.TPSTSalPD org ON src.FTShdDocNo=org.FTShdDocNo
       JOIN #ReadyRegisterBills r ON r.FTShdDocNo=src.FTShdDocNo AND r.FTPosCode=@pos;
      DELETE src FROM dbo.TSHD'+@pos+N' src JOIN dbo.TPSTSalHD org ON src.FTShdDocNo=org.FTShdDocNo
       JOIN #ReadyRegisterBills r ON r.FTShdDocNo=src.FTShdDocNo AND r.FTPosCode=@pos;
      DELETE src FROM dbo.TSVT'+@pos+N' src JOIN dbo.TPSTVoidDT org ON src.FTShdDocNo=org.FTShdDocNo
       JOIN #ReadyRegisterBills r ON r.FTShdDocNo=src.FTShdDocNo AND r.FTPosCode=@pos;';
    EXEC sys.sp_executesql @sql, N'@pos varchar(3), @Day datetime, @time varchar(10), @Operator varchar(100)',
      @pos=@pos,@Day=@Day,@time=@time,@Operator=@Operator;
    SET @pos=CASE @pos WHEN '001' THEN '002' ELSE NULL END;
  END;

  /* BILL SCOPE */
  IF EXISTS (SELECT 1 FROM #RelayAssessment WHERE Reason NOT IN ('eligible','shift_open'))
    RAISERROR('A sale, tax profile or stock line needs review after upload.',16,1);
  IF NOT EXISTS (SELECT 1 FROM dbo.TCNMAcPrd WHERE @Day BETWEEN FDPrdStart AND FDPrdEnd)
    RAISERROR('Accounting date is outside the open period.',16,1);

  SELECT h.FTShdDocNo,h.FTShdDocType,h.FCShdGrand,h.FCShdPaid,
         a.ResolvedCustomer,a.ResolvedName,a.ResolvedAddress INTO #Bills
  FROM dbo.TPSTSalHD h
  JOIN #RelayAssessment a ON a.DocNo=h.FTShdDocNo AND a.DocType=h.FTShdDocType AND a.SourcePos='C'
  WHERE h.FTBchCode=@branch AND a.Reason='eligible';
  IF NOT EXISTS (SELECT 1 FROM #Bills) RAISERROR('No pending sale or return to prove this close.',16,1);
  CREATE UNIQUE CLUSTERED INDEX BillsByDoc ON #Bills(FTShdDocNo);

  -- Ada stages all unmarked detail for a business date. Confirm that every
  -- such line belongs to this plan before letting the native daily procs write.
  IF EXISTS (SELECT 1 FROM dbo.TPSTSalDT d WHERE d.FDShdDocDate=@Day AND d.FTBchCode=@branch
       AND d.FTShdDocType IN ('1','9') AND ISNULL(d.FTSdtStaPrcStk,'')=''
       AND NOT EXISTS (SELECT 1 FROM #Bills b WHERE b.FTShdDocNo=d.FTShdDocNo AND b.FTShdDocType=d.FTShdDocType))
    RAISERROR('Ada date processing includes unplanned sale lines.',16,1);

  -- Native Ada excludes Void from both movements, applies stock control
  -- to stock codes, and explodes set flag 3 only for APdtSet=2.
  SELECT m.DocNo AS FTShdDocNo,m.StockCode AS FTSdtStkCode,
       CASE WHEN m.DocType='1' THEN '3' ELSE '4' END AS CardType,SUM(m.Qty) AS Qty
  INTO #ExpectedCards
  FROM (
      SELECT d.DocNo,d.DocType,d.StockCode,d.Qty
      FROM #RelayDetails d JOIN #Bills b ON b.FTShdDocNo=d.DocNo AND b.FTShdDocType=d.DocType
      WHERE d.SourcePos='C' AND d.LineState<>'4'
      UNION ALL
      SELECT d.DocNo,d.DocType,p.FTPdtStkCode,d.Qty*s.FCPstQty
      FROM #RelayDetails d JOIN #Bills b ON b.FTShdDocNo=d.DocNo AND b.FTShdDocType=d.DocType
      JOIN dbo.TCNTPdtSet s ON s.FTPdtCode=d.Sku JOIN dbo.TCNMPdt p ON p.FTPdtCode=s.FTPstCode
      WHERE d.SourcePos='C' AND d.LineState<>'4' AND d.SetFlag='3' AND @SetPolicy='2'
  ) m
  JOIN dbo.TCNMPdt p ON p.FTPdtCode=m.StockCode AND p.FTPdtStkControl='1'
  GROUP BY m.DocNo,m.StockCode,m.DocType;
  SELECT FTSdtStkCode,SUM(CASE WHEN CardType='3' THEN Qty ELSE -Qty END) AS Qty INTO #ExpectedWarehouse
  FROM #ExpectedCards GROUP BY FTSdtStkCode;
  SELECT e.FTSdtStkCode,ISNULL(SUM(w.FCWahQty),0) AS Qty INTO #BeforeWarehouse
  FROM #ExpectedWarehouse e LEFT JOIN dbo.TCNTPdtInWha w
  ON w.FTPtdStkCode=e.FTSdtStkCode AND w.FTWahCode='001'
  GROUP BY e.FTSdtStkCode;

  EXEC dbo.STP_PRCxUpdQtyNow @branch,@dayText,@time,@Operator,@rc OUTPUT;
  IF ISNULL(@rc,-1)<>0 RAISERROR('Ada quantity refresh failed.',16,1);
  SET @kind='1';
  WHILE @kind IS NOT NULL
  BEGIN
    IF EXISTS (SELECT 1 FROM #Bills WHERE FTShdDocType=@kind)
    BEGIN
      EXEC sys.sp_executesql @clearStage,N'@name varchar(50)',@name=@WorkName;
      IF @kind='1'
        EXEC dbo.STP_DOCxTPSTSalDT1Day @branch,@WorkName,@SetPolicy,0,2,@dayText,@dayText,@time,@Operator,@rc OUTPUT;
      ELSE
        EXEC dbo.STP_DOCxTPSTSalDT9Day @branch,@WorkName,@SetPolicy,0,2,@dayText,@dayText,@time,@Operator,@rc OUTPUT;
      IF ISNULL(@rc,-1)<>0 RAISERROR('Ada aggregate sale or return staging failed.',16,1);
      EXEC dbo.STP_DOCxPrcApprove @WorkName,'','0','1','0',2,@dayText,@time,@Operator,@rc OUTPUT;
      IF ISNULL(@rc,-1)<>0 RAISERROR('Ada warehouse posting failed.',16,1);
      EXEC dbo.STP_SYNxAddLogChange @WorkName,'1','0';
    END;
    SET @kind=CASE @kind WHEN '1' THEN '9' ELSE NULL END;
  END;

  -- Apply the cached pending-quantity change before native Ada recalculates it.
  UPDATE q SET FCPdtQtyNow=ISNULL(q.FCPdtQtyNow,0)+e.Qty
   FROM dbo.TCNTPdtQtyNotApv q JOIN #ExpectedWarehouse e ON e.FTSdtStkCode=q.FTPdtStkCode
   JOIN dbo.TCNMPdt p ON p.FTPdtCode=e.FTSdtStkCode AND p.FCPdtSFactor=1 AND p.FTPdtStkControl='1';
  INSERT dbo.TCNTPdtQtyNotApv(FTPdtStkCode,FCPdtDayEnd,FDPdtDayEnd,FCPdtQtyNow)
   SELECT e.FTSdtStkCode,0,NULL,e.Qty FROM #ExpectedWarehouse e
   INNER JOIN dbo.TCNMPdt p ON p.FTPdtCode=e.FTSdtStkCode AND p.FCPdtSFactor=1 AND p.FTPdtStkControl='1'
   WHERE NOT EXISTS (SELECT 1 FROM dbo.TCNTPdtQtyNotApv q WHERE q.FTPdtStkCode=e.FTSdtStkCode);

  UPDATE d SET FTSdtStaPrcStk='1', FDDateUpd=@Day,FTTimeUpd=@time,FTWhoUpd=@Operator
  FROM dbo.TPSTSalDT d JOIN #Bills b ON b.FTShdDocNo=d.FTShdDocNo;
  UPDATE h SET FTShdStaPrcDoc='1',FTShdStaPrcStk='1',FTShdApvCode=@Operator
  FROM dbo.TPSTSalHD h JOIN #Bills b ON b.FTShdDocNo=h.FTShdDocNo;
  EXEC dbo.STP_PRCxUpdQtyNow @branch,@dayText,@time,@Operator,@rc OUTPUT;
  IF ISNULL(@rc,-1)<>0 RAISERROR('Ada post-sale quantity refresh failed.',16,1);

  DECLARE bills CURSOR LOCAL FAST_FORWARD FOR SELECT FTShdDocNo,FTShdDocType FROM #Bills ORDER BY FTShdDocType,FTShdDocNo;
  OPEN bills;
  FETCH NEXT FROM bills INTO @doc,@kind;
  WHILE @@FETCH_STATUS=0
  BEGIN
    EXEC sys.sp_executesql @clearStage,N'@name varchar(50)',@name=@WorkName;
    UPDATE h SET FTShdStaVatUpld='1',FTShdDocVatFull=@doc,
       FTCstCode=b.ResolvedCustomer,FTShdCstName=b.ResolvedName,FTShdCstAddr=b.ResolvedAddress
    FROM dbo.TPSTSalHD h JOIN #Bills b ON b.FTShdDocNo=h.FTShdDocNo AND b.FTShdDocType=h.FTShdDocType
    WHERE h.FTShdDocNo=@doc AND h.FTBchCode=@branch AND h.FTShdDocType=@kind;
    IF @kind='1'
      EXEC dbo.STP_DOCxTACTVatDT1 @branch,@WorkName,@SetPolicy,'1',0,2,@doc,@dayText,@time,@Operator,@rc OUTPUT;
    ELSE
      EXEC dbo.STP_DOCxTACTVatDT9 @branch,@WorkName,@SetPolicy,'1',0,2,@doc,@dayText,@time,@Operator,@rc OUTPUT;
    IF ISNULL(@rc,-1)<>0 RAISERROR('Ada simplified receipt staging failed.',16,1);
    EXEC dbo.STP_DOCxPrcApprove @WorkName,@doc,'0','0','1',2,@dayText,@time,@Operator,@rc OUTPUT;
    IF ISNULL(@rc,-1)<>0 RAISERROR('Ada per-bill Stock Card posting failed.',16,1);
    EXEC dbo.STP_SYNxAddLogChange @WorkName,'0','1';
    UPDATE dbo.TPSTSalDT SET FTSdtStaPrcStkCrd='1'
     WHERE FTShdDocNo=@doc AND FTBchCode=@branch AND FTShdDocType=@kind;
    UPDATE dbo.TPSTSalHD SET FTShdStaVatUpld='1',FTShdStaVatType='3'
     WHERE FTShdDocNo=@doc AND FTBchCode=@branch AND FTShdDocType=@kind;
    FETCH NEXT FROM bills INTO @doc,@kind;
  END;
  CLOSE bills;
  DEALLOCATE bills;

  SELECT c.FTStkDocNo,c.FTPdtStkCode,c.FTStkType,c.FCStkQty INTO #ActualCards
  FROM dbo.TCNTPdtStkCard c JOIN #Bills b ON b.FTShdDocNo=c.FTStkDocNo
  WHERE c.FTBchCode=@branch AND c.FTWahCode='001' AND c.FTStkType IN ('3','4') AND c.FDStkDate=@Day;
  IF (SELECT COUNT(*) FROM #ExpectedCards)<>(SELECT COUNT(*) FROM #ActualCards)
    OR EXISTS (SELECT 1 FROM #ExpectedCards e FULL OUTER JOIN #ActualCards a
        ON a.FTStkDocNo=e.FTShdDocNo AND a.FTPdtStkCode=e.FTSdtStkCode AND a.FTStkType=e.CardType
        WHERE e.FTShdDocNo IS NULL OR a.FTStkDocNo IS NULL OR ABS(e.Qty-a.FCStkQty)>0.000001)
    RAISERROR('Stock Card readback does not match the paid receipts.',16,1);
  IF EXISTS (SELECT e.FTSdtStkCode FROM #ExpectedWarehouse e
    JOIN #BeforeWarehouse b ON b.FTSdtStkCode=e.FTSdtStkCode
    LEFT JOIN dbo.TCNTPdtInWha w ON w.FTPtdStkCode=e.FTSdtStkCode AND w.FTWahCode='001'
    GROUP BY e.FTSdtStkCode,e.Qty,b.Qty HAVING ABS(ISNULL(SUM(w.FCWahQty),0)-(b.Qty-e.Qty))>0.00001)
    RAISERROR('Retail warehouse readback does not match the paid receipts.',16,1);
  IF EXISTS (SELECT 1 FROM dbo.TPSTSalHD h JOIN #Bills b ON b.FTShdDocNo=h.FTShdDocNo
     WHERE h.FTBchCode=@branch AND (ISNULL(h.FTShdStaPrcDoc,'')<>'1' OR ISNULL(h.FTShdStaPrcStk,'')<>'1'
       OR ISNULL(h.FTShdStaVatUpld,'')<>'1' OR ISNULL(h.FTShdDocVatFull,'')<>b.FTShdDocNo
       OR ISNULL(h.FTShdStaVatType,'')<>'3'
       OR ISNULL(h.FTCstCode,'')<>ISNULL(b.ResolvedCustomer,'')
       OR ISNULL(h.FTShdCstName,'')<>ISNULL(b.ResolvedName,'')
       OR ISNULL(h.FTShdCstAddr,'')<>ISNULL(b.ResolvedAddress,'')
       OR ISNULL(h.FCShdGrand,0)<>ISNULL(b.FCShdGrand,0) OR ISNULL(h.FCShdPaid,0)<>ISNULL(b.FCShdPaid,0)))
    OR EXISTS (SELECT 1 FROM dbo.TACTVatHD v JOIN #Bills b ON v.FTXihDocNo=b.FTShdDocNo WHERE v.FTBchCode=@branch)
    OR EXISTS (SELECT 1 FROM dbo.TPSTSalDT d JOIN #Bills b ON b.FTShdDocNo=d.FTShdDocNo
               WHERE ISNULL(d.FTSdtStaPrcStk,'')<>'1' OR ISNULL(d.FTSdtStaPrcStkCrd,'')<>'1')
    RAISERROR('Simplified receipt or sale status readback failed.',16,1);

  INSERT dbo.TSysLog (FTSlgCode,FTSlgDesc,FTSlgOld,FTSlgNew,FDDateUpd,FTTimeUpd,FTWhoUpd,FDDateIns,FTTimeIns,FTWhoIns)
  VALUES ('PRC','Message information',N'รวมยอด ใบเสร็จอย่างย่อ','Processing completed. !!!',@startTime,@time,@Operator,@startTime,@time,@Operator);
  EXEC sys.sp_executesql @clearStage,N'@name varchar(50)',@name=@WorkName;
  DELETE dbo.TCNTLockDoc WHERE FTLokDocNo='PA' AND FTLokDocType='0' AND FTLokHwName=@WorkName;
  COMMIT TRANSACTION;
  SELECT (SELECT COUNT(*) FROM #Bills) AS BillCount,
         (SELECT COUNT(*) FROM #ActualCards) AS CardCount,
         (SELECT COUNT(*) FROM #ExpectedWarehouse) AS WarehouseCodes,
         @skipped AS SkippedRegisterBills;
  SELECT b.FTShdDocNo AS PostedDocument,b.FTShdDocType AS PostedType,
         CONVERT(decimal(19,2),ISNULL(b.FCShdGrand,0)) AS DocumentTotal,
         (SELECT COUNT(*) FROM #ActualCards a WHERE a.FTStkDocNo=b.FTShdDocNo) AS DocumentCardRows
  FROM #Bills b ORDER BY b.FTShdDocNo;
END TRY
BEGIN CATCH
  IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
  DECLARE @message nvarchar(2048);
  SET @message=ERROR_MESSAGE();
  RAISERROR('%s',16,1,@message);
END CATCH;
