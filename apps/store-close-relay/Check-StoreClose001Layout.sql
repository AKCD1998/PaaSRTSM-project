SET NOCOUNT ON;
SET LOCK_TIMEOUT 2000;

-- The posting template copies register rows in column order.
-- Fail the preview if Ada has any source beyond the two sources it handles.
IF (SELECT COUNT(*) FROM sys.tables
    WHERE schema_id=SCHEMA_ID('dbo') AND name LIKE 'TSHD[0-9][0-9][0-9]') <> 2
   OR OBJECT_ID('dbo.TSHD001','U') IS NULL OR OBJECT_ID('dbo.TSHD002','U') IS NULL
   OR EXISTS (
      SELECT FTPosCode FROM dbo.TPSTLogIn
      WHERE FTLogStatus='1' AND ISNULL(FTPosCode,'') NOT IN ('','001','002')
      UNION ALL
      SELECT FTPosCode FROM dbo.TPSTLogInSub
      WHERE FTLogStatus IN ('1','2') AND FTLogStaPrc='1'
        AND ISNULL(FTPosCode,'') NOT IN ('','001','002')
   )
BEGIN
    SELECT 'Expected exactly POS 001 and POS 002 in Ada.';
    RETURN;
END;

DECLARE @layouts TABLE (SourceName sysname, TargetName sysname);
INSERT INTO @layouts VALUES ('TSHD001','TPSTSalHD'), ('TSHD002','TPSTSalHD'),
    ('TSDT001','TPSTSalDT'), ('TSDT002','TPSTSalDT'), ('TSRC001','TPSTSalRC'), ('TSRC002','TPSTSalRC'),
    ('TSPD001','TPSTSalPD'), ('TSPD002','TPSTSalPD'), ('TSVT001','TPSTVoidDT'), ('TSVT002','TPSTVoidDT');

DECLARE @issue nvarchar(255);
SELECT TOP (1) @issue='Register table differs from the posting layout: ' + p.SourceName
FROM @layouts p
WHERE OBJECT_ID('dbo.'+p.SourceName,'U') IS NULL OR OBJECT_ID('dbo.'+p.TargetName,'U') IS NULL
   OR EXISTS (
      SELECT column_id, name, system_type_id, max_length, precision, scale, is_identity, is_computed
      FROM sys.columns WHERE object_id=OBJECT_ID('dbo.'+p.SourceName,'U')
      EXCEPT
      SELECT column_id, name, system_type_id, max_length, precision, scale, is_identity, is_computed
      FROM sys.columns WHERE object_id=OBJECT_ID('dbo.'+p.TargetName,'U')
   )
   OR (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID('dbo.'+p.SourceName,'U'))
      <> (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID('dbo.'+p.TargetName,'U'));
IF @issue IS NOT NULL
BEGIN
    SELECT @issue;
    RETURN;
END;

DECLARE @procedures TABLE (ProcName sysname, ExpectedParams int, HasResultParameter bit);
INSERT INTO @procedures VALUES ('STP_DOCxPrcApprove',10,1), ('STP_DOCxTACTVatDT1',11,1),
    ('STP_DOCxTACTVatDT9',11,1), ('STP_DOCxTPSTSalDT1Day',10,1), ('STP_DOCxTPSTSalDT9Day',10,1),
    ('STP_PRCxUpdQtyNow',5,1), ('STP_SYNxAddLogChange',3,0);

-- Only dbo can establish that there are no triggers rather than no visible triggers.
DECLARE @canOmitSyncLog bit;
SET @canOmitSyncLog = CASE
    WHEN OBJECT_ID(N'dbo.STP_SYNxAddLogChange', N'P') IS NULL
         AND USER_NAME() = N'dbo' AND NOT EXISTS (SELECT 1 FROM sys.triggers)
    THEN 1 ELSE 0 END;

SELECT TOP (1) 'Missing, not executable, or different signature: ' + p.ProcName
FROM @procedures p
WHERE (p.ProcName <> 'STP_SYNxAddLogChange' OR @canOmitSyncLog = 0)
  AND (OBJECT_ID('dbo.'+p.ProcName,'P') IS NULL
   OR ISNULL(HAS_PERMS_BY_NAME('dbo.'+p.ProcName,'OBJECT','EXECUTE'),0) <> 1
   OR (SELECT COUNT(*) FROM sys.parameters WHERE object_id=OBJECT_ID('dbo.'+p.ProcName,'P')) <> p.ExpectedParams
   OR NOT EXISTS (SELECT 1 FROM sys.parameters
      WHERE object_id=OBJECT_ID('dbo.'+p.ProcName,'P') AND parameter_id=p.ExpectedParams
        AND is_output=p.HasResultParameter));
