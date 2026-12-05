
-- @branch and @Day are bound by the caller. Output is used by both Preview and Apply.
DECLARE @SetPolicy varchar(4), @AnonymousCustomer varchar(30), @SettingsValid bit;
SELECT @SetPolicy = MAX(CASE WHEN FTSysCode='APdtSet' THEN RTRIM(FTSysUsrValue) END),
       @AnonymousCustomer = MAX(CASE WHEN FTSysCode='ACstDef' THEN RTRIM(FTSysUsrValue) END),
       @SettingsValid = CASE WHEN COUNT(*)=2 THEN 1 ELSE 0 END
FROM dbo.TSysConfig
WHERE FTSysCode IN ('APdtSet','ACstDef') AND FTSysSeq='001' AND FTSysApp='All';

SELECT 'C' AS SourcePos, h.FTShdDocNo AS DocNo,h.FTShdDocType AS DocType,
       h.FDShdDocDate AS DocDate,h.FTWahCode AS Warehouse,h.FTShdStaPaid AS Paid,
       h.FTShdStaPrcDoc AS DocPosted,h.FTShdStaPrcStk AS StockPosted,h.FTShdStaVatUpld AS VatPosted,
       h.FTShdStaVatType AS VatType,h.FTShdStaVatSend AS VatSend,h.FTShdDocVatFull AS VatRef,
       h.FTCstCode AS CustomerCode,h.FTShdCstName AS CustomerName,h.FTShdCstAddr AS CustomerAddress,
       CAST('ready' AS varchar(24)) AS RegisterState
INTO #RelayHeads
FROM dbo.TPSTSalHD h
WHERE h.FTBchCode=@branch AND h.FDShdDocDate>=@Day AND h.FDShdDocDate<DATEADD(day,1,@Day)
  AND h.FTShdStaDoc='1' AND (ISNULL(h.FTShdStaPrcDoc,'')='' OR ISNULL(h.FTShdStaVatUpld,'')='');

INSERT #RelayHeads
SELECT h.SourcePos,h.FTShdDocNo,h.FTShdDocType,h.FDShdDocDate,h.FTWahCode,h.FTShdStaPaid,
       h.FTShdStaPrcDoc,h.FTShdStaPrcStk,h.FTShdStaVatUpld,h.FTShdStaVatType,h.FTShdStaVatSend,h.FTShdDocVatFull,
       h.FTCstCode,h.FTShdCstName,h.FTShdCstAddr,
       CASE WHEN EXISTS (SELECT 1 FROM dbo.TPSTLogInSub l WHERE l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
             AND l.FTLogStatus='2' AND l.FTLogStaPrc='1') THEN 'ready'
            WHEN EXISTS (SELECT 1 FROM dbo.TPSTLogInSub l WHERE l.FTPosCode=h.FTPosCode AND l.FTLogCode=h.FTLogCode
             AND l.FTLogStatus='1' AND l.FTLogStaPrc='1') THEN 'shift_open'
            ELSE 'upload_pending' END
FROM (
    SELECT '1' AS SourcePos, FTBchCode,FTShdDocNo,FTShdDocType,FDShdDocDate,FTWahCode,FTShdStaPaid,
           FTShdStaPrcDoc,FTShdStaPrcStk,FTShdStaVatUpld,FTShdStaVatType,FTShdStaVatSend,FTShdDocVatFull,
           FTCstCode,FTShdCstName,FTShdCstAddr,FTPosCode,FTLogCode,FTShdStaDoc FROM dbo.TSHD001
    UNION ALL
    SELECT '2',FTBchCode,FTShdDocNo,FTShdDocType,FDShdDocDate,FTWahCode,FTShdStaPaid,
           FTShdStaPrcDoc,FTShdStaPrcStk,FTShdStaVatUpld,FTShdStaVatType,FTShdStaVatSend,FTShdDocVatFull,
           FTCstCode,FTShdCstName,FTShdCstAddr,FTPosCode,FTLogCode,FTShdStaDoc FROM dbo.TSHD002
) h
WHERE h.FTBchCode=@branch AND h.FDShdDocDate>=@Day AND h.FDShdDocDate<DATEADD(day,1,@Day)
  AND h.FTShdStaDoc='1' AND h.FTShdStaPaid='3'
  AND NOT EXISTS (SELECT 1 FROM dbo.TPSTSalHD m WHERE m.FTBchCode=h.FTBchCode AND m.FTShdDocNo=h.FTShdDocNo AND m.FTShdDocType=h.FTShdDocType);

SELECT h.SourcePos,h.DocNo,h.DocType,d.FTPdtCode AS Sku,d.FTSdtStkCode AS StockCode,d.FCSdtQtyAll AS Qty,
       d.FTSdtStaPdt AS LineState,d.FTPdtStaSet AS SetFlag,d.FTWahCode AS Warehouse,
       d.FDShdDocDate AS LineDate,d.FTSdtStaPrcStk AS StockPosted,d.FTSdtStaPrcStkCrd AS CardPosted
INTO #RelayDetails
FROM #RelayHeads h
JOIN dbo.TPSTSalDT d ON h.SourcePos='C' AND d.FTBchCode=@branch AND d.FTShdDocNo=h.DocNo AND d.FTShdDocType=h.DocType
WHERE h.RegisterState='ready'
UNION ALL
SELECT h.SourcePos,h.DocNo,h.DocType,d.FTPdtCode,d.FTSdtStkCode,d.FCSdtQtyAll,
       d.FTSdtStaPdt,d.FTPdtStaSet,d.FTWahCode,d.FDShdDocDate,d.FTSdtStaPrcStk,d.FTSdtStaPrcStkCrd
FROM #RelayHeads h
JOIN dbo.TSDT001 d ON h.SourcePos='1' AND d.FTBchCode=@branch AND d.FTShdDocNo=h.DocNo AND d.FTShdDocType=h.DocType
WHERE h.RegisterState='ready'
UNION ALL
SELECT h.SourcePos,h.DocNo,h.DocType,d.FTPdtCode,d.FTSdtStkCode,d.FCSdtQtyAll,
       d.FTSdtStaPdt,d.FTPdtStaSet,d.FTWahCode,d.FDShdDocDate,d.FTSdtStaPrcStk,d.FTSdtStaPrcStkCrd
FROM #RelayHeads h
JOIN dbo.TSDT002 d ON h.SourcePos='2' AND d.FTBchCode=@branch AND d.FTShdDocNo=h.DocNo AND d.FTShdDocType=h.DocType
WHERE h.RegisterState='ready';

SELECT h.SourcePos,h.DocNo,h.DocType,c.FTCstCode AS ResolvedCustomer,
       c.FTCstName AS ResolvedName,c.FTCstAddr AS ResolvedAddress,
       CAST(CASE
         WHEN h.RegisterState<>'ready' THEN h.RegisterState
         WHEN h.DocDate<>@Day OR ISNULL(h.Warehouse,'')<>'001' OR ISNULL(h.Paid,'')<>'3' OR ISNULL(h.DocType,'') NOT IN ('1','9') THEN 'unsupported_document'
         WHEN ISNULL(h.VatType,'')<>'3' OR ISNULL(h.VatSend,'')<>'1' OR ISNULL(h.VatRef,'')<>'' THEN 'separate_tax_document'
         WHEN ISNULL(h.DocPosted,'')<>'' OR ISNULL(h.VatPosted,'')<>'' OR ISNULL(h.StockPosted,'')<>'' THEN 'partially_posted'
         WHEN @SettingsValid<>1 OR ISNULL(@SetPolicy,'') NOT IN ('1','2') OR ISNULL(@AnonymousCustomer,'')='' THEN 'unverified_settings'
         WHEN c.FTCstCode IS NULL THEN 'unknown_customer'
         WHEN (NULLIF(RTRIM(h.CustomerName),'') IS NOT NULL AND ISNULL(RTRIM(c.FTCstName),'')<>RTRIM(h.CustomerName))
           OR (NULLIF(RTRIM(h.CustomerAddress),'') IS NOT NULL AND ISNULL(RTRIM(c.FTCstAddr),'')<>RTRIM(h.CustomerAddress)) THEN 'customer_fields_differ'
         WHEN EXISTS (SELECT 1 FROM #RelayHeads dup WHERE dup.DocNo=h.DocNo
           GROUP BY dup.DocNo HAVING COUNT(*)>1) THEN 'duplicate_document'
         WHEN NOT EXISTS (SELECT 1 FROM #RelayDetails d WHERE d.SourcePos=h.SourcePos AND d.DocNo=h.DocNo AND d.DocType=h.DocType
           AND d.LineState=CASE WHEN h.DocType='1' THEN '1' ELSE '2' END) THEN 'no_effective_sale_line'
         WHEN EXISTS (SELECT 1 FROM #RelayDetails d WHERE d.SourcePos=h.SourcePos AND d.DocNo=h.DocNo AND d.DocType=h.DocType
           AND (d.LineDate<>@Day OR ISNULL(d.Warehouse,'')<>'001' OR ISNULL(d.StockPosted,'')<>'' OR ISNULL(d.CardPosted,'')<>''
                OR ISNULL(d.LineState,'') NOT IN (CASE WHEN h.DocType='1' THEN '1' ELSE '2' END,'4'))) THEN 'unsupported_sale_line'
         WHEN EXISTS (
           SELECT 1 FROM #RelayDetails d LEFT JOIN dbo.TCNMPdt p ON p.FTPdtCode=d.StockCode
           WHERE d.SourcePos=h.SourcePos AND d.DocNo=h.DocNo AND d.DocType=h.DocType AND d.LineState<>'4'
             AND (ISNULL(d.Qty,0)<=0 OR ISNULL(d.SetFlag,'') NOT IN ('1','2','3')
               OR p.FTPdtCode IS NULL OR ISNULL(p.FTPdtStkControl,'') NOT IN ('1','2'))
         ) THEN 'invalid_stock_item'
         WHEN @SetPolicy='2' AND EXISTS (
           SELECT 1 FROM #RelayDetails d WHERE d.SourcePos=h.SourcePos AND d.DocNo=h.DocNo AND d.DocType=h.DocType
             AND d.LineState<>'4' AND d.SetFlag='3' AND (
               NOT EXISTS (SELECT 1 FROM dbo.TCNTPdtSet s WHERE s.FTPdtCode=d.Sku)
               OR EXISTS (SELECT 1 FROM dbo.TCNTPdtSet s LEFT JOIN dbo.TCNMPdt item ON item.FTPdtCode=s.FTPstCode
                  LEFT JOIN dbo.TCNMPdt stock ON stock.FTPdtCode=item.FTPdtStkCode
                  WHERE s.FTPdtCode=d.Sku AND (ISNULL(s.FCPstQty,0)<=0 OR stock.FTPdtCode IS NULL
                     OR ISNULL(stock.FTPdtStkControl,'') NOT IN ('1','2')))
             )
         ) THEN 'invalid_set_components'
         WHEN EXISTS (SELECT 1 FROM dbo.TCNTPdtStkCard a WHERE a.FTBchCode=@branch AND a.FTStkDocNo=h.DocNo)
           OR EXISTS (SELECT 1 FROM dbo.TCNTPdtStkCardBch a WHERE a.FTBchCode=@branch AND a.FTStkDocNo=h.DocNo)
           OR EXISTS (SELECT 1 FROM dbo.TACTVatHD a WHERE a.FTBchCode=@branch AND a.FTXihDocNo=h.DocNo) THEN 'existing_posting'
         ELSE 'eligible'
       END AS varchar(40)) AS Reason
INTO #RelayAssessment
FROM #RelayHeads h
LEFT JOIN dbo.TCNMCst c ON c.FTCstCode=COALESCE(NULLIF(RTRIM(h.CustomerCode),''), @AnonymousCustomer);

/* END BILL SCOPE */
