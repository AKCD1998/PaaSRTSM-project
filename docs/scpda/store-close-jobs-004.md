# Store Close Relay สาขา 004

ชุดแรกของคำสั่ง **ประมวลผล 004** ครอบคลุมคิว Preview, ตัวรับฝั่ง Windows และ Apply สำหรับ SERVER004 / AdaAcc / 004 / 001 Retail ผล Preview ใช้ตรวจสภาพบิลและผลัดก่อนรับงาน Apply

## ตรวจจากเครื่องสาขา

ใช้ Windows identity ที่จะรัน Relay บน `SERVER004` และยืนยัน SQL instance จาก Services/SSMS ทะเบียนเดิมระบุ `SQLEXPRESS` และ `AdaAcc` เป็นตัวเลือกตั้งต้นจากงาน Sync เก่า ให้อ่านกลับจากเครื่องจริง

1. วางไฟล์ `Receive-StoreClose004Preview.ps1`, `StoreClose004Preview.psm1` และ `Read-StoreClose004Preview.sql` ไว้คู่กัน ถ้าจะรัน Apply ให้เพิ่ม `Invoke-AdaStoreClose004.ps1` และ `Close-Store005-ObservedSales.sql` จากชุดเดียวกัน เปิด Windows PowerShell ในโฟลเดอร์นั้น
2. อ่านเครื่อง ฐาน สาขา คลัง และตารางทะเบียนขายโดยไม่ใช้คีย์หรือคิว

   ```powershell
   powershell.exe -NoProfile -File .\Receive-StoreClose004Preview.ps1 -Mode Identity -SqlInstance SQLEXPRESS -Database AdaAcc
   ```

3. ใช้ SQL server ที่อ่านกลับ คลังของรอบนับ และรายชื่อตารางของเครื่องขายที่ยืนยันแล้วเรียก `-Mode CheckOnly` ใน Windows PowerShell โดยส่ง `-ExpectedSqlServer`, `-WarehouseCode`, `-RegisterTables`, `-Calendar` และวันธุรกิจ `-BusinessDate` ตรวจยอดเทียบกับวันปิดผลัดที่รู้ว่ามีบิลก่อนเลือกปฏิทิน ตัวรับรองรับ `Gregorian` และ `Buddhist` ถ้าพบบิลในช่วงวันที่อีกปฏิทินให้คืนสถานะ blocked

   ผลนับบิลเป็นข้อมูลระดับ **สาขา** รหัสคลังใช้ยืนยันขอบเขตงานนับ คลังและรหัส POS ที่เกี่ยวข้องต้องยืนยันแยกก่อนทดสอบงานเขียน

## ผล CheckOnly จากฐานจริง วันที่ 5 ธ.ค. 2569

ผู้ใช้รัน CheckOnly บน `SERVER004\SQLEXPRESS / AdaAcc` สำหรับวันธุรกิจ 4 ธ.ค. 2569 ผล `Gregorian` วันที่ SQL `2026-12-04` พบ 111 บิลขาย/คืนที่เข้าเงื่อนไขของสาขาและมีสถานะลงสต๊อกแล้วทั้ง 111, บิลค้างลงสต๊อก/รออัปโหลด/ผลัดเปิด/บิลที่พักใน buffer เป็น 0 และไม่พบแถวในปฏิทินอีกแบบ การรัน `Buddhist` วันที่ SQL `2569-12-04` ถูกพักด้วย `alternate_date_rows=111` กำหนด `-Calendar Gregorian` สำหรับนำร่อง 004 และเก็บการตรวจแถวต่างปฏิทินไว้ ขอบเขตคือยอดบิลรวมสาขา 004 และยืนยันตัวปลายทาง `001 Retail` แล้ว สถานะ `processorConfigured=false` ตรงกับรุ่น Preview

## คิว Preview บน StockDay

เส้นทาง `/api/store-close-jobs-004` ใช้ `X-Store-Close-Key` กับคีย์เฉพาะ `STORE_CLOSE_004_SUBMIT_KEY` และ `STORE_CLOSE_004_RECEIVER_KEY` คิวจะปิดถ้าขาดคีย์หรือคีย์ซ้ำกับบทบาทหรือชุด 005 ที่ตรวจใน config ใช้ migration `101_add_store_close_jobs_004.sql` หลัง migration 099 และ 100

- Edit Chavit ส่ง `POST /` แบบ `{"branchCode":"004","businessDate":"2026-12-08"}` และอ่าน `GET /:id` วันธุรกิจระบุแบบ ค.ศ.
- ตัวรับรัน `-Mode Poll` ด้วยค่าเดียวกับ CheckOnly และคีย์ Receiver จากสภาพแวดล้อมที่กำหนดให้ตัวรับ เก็บจำนวนบิลและสถานะ `previewed` จาก `POST /claim` และ `POST /:id/complete`
- ส่งรอบเดิมได้ `jobId` เดิม หากต้องอ่านใหม่หลังผลัดเปลี่ยนใช้ `POST /:id/recheck` แล้วส่งผู้รับมาอ่านใหม่
- เปิด Apply เฉพาะ 004 ด้วย `STORE_CLOSE_004_ENABLE_APPLY=true` ตัวรับต้องเรียก `-Mode Poll -EnableApply -Operator <รหัสผู้ปฏิบัติงาน Ada>` และใช้ Windows identity ที่มีสิทธิ์บน AdaAcc
- `POST /:id/authorize` ใช้ `{"confirm":true}` สำหรับ job ของวันที่ธุรกิจไทยปัจจุบัน หลัง Preview รายงาน `processorConfigured=true` คิวจะให้ lease งาน Apply เพียงครั้งเดียว ตัวรับตรวจจำนวนบิลพักและผลัดใหม่ก่อนทำงาน
- ใช้ขั้นสำรอง full copy-only พร้อม checksum และอ่านกลับก่อนลงสต๊อก/รวมยอดใบเสร็จอย่างย่อ กรณีไม่มีบิลพร้อม ผลจะแสดง `no_eligible_bills` กับเลข backup set และจำนวนบิลข้าม ถ้าส่งผลล้มเหลวให้เปิดตัวรับด้วยโฟลเดอร์ state เดิมเพื่อส่งใบผลเดิม คิวที่ Apply หมด lease รอตรวจผล

## ทดสอบ Apply ของสาขา 004

ผู้ใช้อนุญาตให้ทดลองผ่าน Relay บนฐานจริง `AdaAcc` ของ `SERVER004\SQLEXPRESS` โดยข้ามการรันบนสำเนา ตัวประมวลผลตรึง SQL ต้นแบบด้วย SHA-256 และเปลี่ยนเฉพาะรหัสสาขากับชื่อ application lock ก่อนใช้ ยืนยันผลจาก job ID, backup set และจำนวนเอกสาร/Stock Card/รหัสสินค้าอัปเดตจริงแยกจากผล Preview ถ้ารอบทดลองไม่มีบิลพร้อม ให้รายงานว่าได้หลักฐานเฉพาะการส่งคิวและสำรองฐาน ส่วนการลงสต๊อกและรวมใบเสร็จยังรอรอบที่มีบิลพร้อม

## หลักฐานก่อนทำ Apply วันที่ 5 ธ.ค. 2569

- บน AdaAcc ของ SERVER004 พบ stored procedures ครบทั้ง 7 ชื่อ และจำนวนพารามิเตอร์ตรงกับ call sites ต้นแบบ 005 ทุกรายการ คือ `STP_DOCxPrcApprove` 10, `STP_DOCxTACTVatDT1/9` อย่างละ 11, `STP_DOCxTPSTSalDT1/9Day` อย่างละ 10, `STP_PRCxUpdQtyNow` 5 และ `STP_SYNxAddLogChange` 3 ยังต้องเทียบผลการทำงานของ 004 บนสำเนา
- `msdb` รายงาน full backup ล่าสุด `backupSetId=1252` เสร็จ 07:53:22 น. เวลาไทย โดย `has_backup_checksums=False` พบไฟล์ SMB ที่เวลาแก้ไขตรงกัน `\\100.113.59.42\D\X-Database\Tawin\BackUp_DB\AdaAcc261205075218.bak` ขนาด 3,668,369,920 ไบต์ ยืนยันไฟล์ด้วยหัวสำรองหรือ metadata สื่อก่อนใช้และยืนยันด้วยการกู้บนเครื่องทดลองแยก บันทึกผลกู้แยกจาก metadata
- ในสำเนาให้เทียบผลทั้งสามงานของ Ada และ Relay ได้แก่ สถานะหัวบิลกับ Stock Card/ยอดคลัง, ยอดเอกสารย่อ และการสำรองพร้อมผลตรวจไฟล์ เลือกกรณีที่มีบิลเข้าเกณฑ์จริง ถ้าสำเนามีแต่บิลลงสต๊อกแล้วให้ระบุเป็นผลกรณีไม่มีงาน และหากรันซ้ำต้องไม่มีรายการเคลื่อนไหวซ้ำ การกู้สำเนาขนาดนี้ใช้ปลายทางและช่วงงานที่ผ่านกฎ SC-Shared-Compute

## ชุดทดสอบ

`tests/store_close_004_postgres.test.js` ทดสอบคิวจริงใน PostgreSQL แยกผ่าน `STORE_CLOSE_004_FIXTURE_URL` และจำลองผลอ่าน Ada ใน PowerShell ใช้ชื่อฐาน `store_close_004_fixture` และบัญชี `close004_fixture` บน loopback เท่านั้น


## กติกา Void สินค้าชุด และข้อมูลลูกค้า

ใช้ร่วมกันกับ 001, 004 และ 005 ตามกติกาผลัดเดียวกัน Preview แสดงเลขและประเภทใบพร้อม เหตุผลของใบรอผลัด/อัปโหลด และใบที่ต้องตรวจเพิ่ม คิว Apply ตรวจรายการใหม่บน POS1 ก่อนสำรอง และตรวจอีกครั้งในธุรกรรมหลังอัปโหลดบิลพร้อมจากทะเบียนขาย ปิดทั้งรอบเมื่อ Ada ต้องอ่านรายการที่อยู่นอกขอบเขตรอบที่ยืนยันได้ เพราะ stored procedure รายวันอ่านตามสาขาและวันธุรกิจ

- Ada เก็บคู่บรรทัด Void สถานะ 4 ไว้และตั้งสถานะประมวลผลบรรทัดหลังจบงาน สินค้าในคู่ที่ยกเลิกไม่ลง Stock Card รายการขาย/คืนที่เหลือลงบัญชีตามชนิดเอกสาร ตัวอย่างย้อนหลังสาขา 004 วันที่ 3 ธ.ค. พบ Stock Card ของสินค้าที่ขายจริง และไม่มี Stock Card ของรหัสที่มีเฉพาะบรรทัด Void
- สินค้าที่เป็นส่วนประกอบแต่ขายเดี่ยว สถานะชุด 2 ลงสต๊อกตามรหัสสต๊อกของรายการนั้นเอง ตัวชุดสถานะ 3 ใช้ APdtSet ของสาขา ค่า 2 ลงส่วนประกอบตามจำนวนต่อชุด และลงรหัสของตัวชุดด้วยเมื่อรหัสนั้นเปิดควบคุมสต๊อก ค่า 1 ตัดจากบรรทัดขายเท่านั้น ส่วนประกอบที่จ่ายจากเอกสารแยกมีรอบของตนเอง หลักฐานสาขา 004 วันที่ 27 พ.ย. พบชุดที่ตัวแม่ปิดควบคุมสต๊อก มี Stock Card เฉพาะ 3 ส่วนประกอบ ค่า APdtSet ที่อ่านจากระบบจริงคือ 004/005 เท่ากับ 2 และ 001 เท่ากับ 1
- ใบเสร็จย่อประเภท 3 ใช้เลขบิลเดิมอ้างอิง เก็บรหัสลูกค้าและชื่อ/ที่อยู่จากทะเบียนลูกค้าบนหัวบิล ใช้ ACstDef เมื่อหัวบิลยังไม่มีรหัส หลักฐาน 004 ช่วง 20 พ.ย.–4 ธ.ค. พบใบย่อขายที่ประมวลผลแล้ว 1,673 ใบ และใบคืน 8 ใบที่ชื่อ/ที่อยู่ตรงกับทะเบียนและอ้างเลขเดิม ใบกำกับแยกประเภท 2 ที่พบมีเลขอ้างอิงอีกเลขและข้อมูลลูกค้าตรงกันใน TACTVatHD ให้ตรวจแยกก่อน Apply หากใบมีข้อมูลลูกค้าที่จับคู่ทะเบียนไม่ได้หรือมีเอกสารภาษีแยก
- หลักฐานกฎการตัดสต๊อกมาจาก Ada Source_SQL ของ STP_DOCxTPSTSalDT1Day, STP_DOCxTPSTSalDT9Day, STP_DOCxTACTVatDT1 และ STP_DOCxTACTVatDT9 ที่ SHA-256 ตรงกันทั้งสามสาขา เทียบกับหัวบิล บรรทัด และ Stock Card ที่ลงแล้ว ผล Apply คืนเลขใบ ยอดเอกสาร และจำนวน Stock Card ต่อใบ ช่องยอดรวมของใบคืนอิงเครื่องหมายจากหัวบิล Ada

### Branch 001 requests from Edit Chavit

On SC_001, keep \SCStoreClose001QueueReceiver as SYSTEM with a one-minute repeat and IgnoreNew.
The launcher reads its machine-bound 001 profile and key in C:\ProgramData\SCRelayWizard\001 and
shares the protected receipts directory and relay mutex. Disable the legacy \SCRelayWizard-001
task at 21:10. Edit Chavit starts Store Close by submitting to /api/store-close-jobs-001.

Use the returned job ID for Preview and confirmed Apply on the same Thai business date. Preview
shows ready bills, bills awaiting closure or upload, review reasons, and the number of open POS
registers. Apply processes eligible unposted bills, summarizes the receipts, verifies its backup,
and reports skipped open-shift bills. The receiver and SQL recheck the live state before writing.
Unknown upload state, a populated central buffer, or an unsupported document stops Apply.
If all eligible work has already been done, repeats retain the same job and Apply receipt.

A result with skipped bills returns completionScope=ready_bills_only. Once those bills are ready,
recheck and authorize the same business-day job. Keep the prior Apply receipt in the history.

The independent Morning 08:20 task remains scheduled. Store Close completion does not launch
Morning or certify that a Morning run contains every bill. When preparing an inventory count after
closing, confirm that the close covers the business day, request the separate Morning Full Sync,
and verify its run ID and Retail snapshot before releasing the count sheets.

## การตรวจพื้นที่สำรองก่อน Apply (ทุกสาขา)

ตัวรับรุ่นใหม่คืน `preview.backupCapacity` จากปลายทางจริงและขนาดไฟล์ฐาน Ada ที่จัดสรร เผื่อพื้นที่ 1 GiB. สาขา 003 ใช้ `C:\ProgramData\SCStockCount003\Backups` ตามผลตรวจ 21 ธ.ค. 2569; สาขาอื่นใช้ตำแหน่งใน adapter. ฝั่งผู้สั่งใช้ `{confirm:true,requireBackupCapacity:true}` กับ authorize. ตัวรับตรวจซ้ำก่อนเริ่มสำรอง; ถ้าไม่พอให้คืน blocked / backup_space_insufficient. ถ้า BACKUP หรือ VERIFYONLY ล้มก่อนเข้า SQL posting ให้คืน blocked / backup_failed_before_posting. หลังแก้พื้นที่ให้ recheck งานเดิม. กรณี processor_outcome_unknown ยังต้องตรวจผลจริงก่อนกู้คิว. ไม่ลบไฟล์สำรองอัตโนมัติ.

อัปเกรดไฟล์ adapter, receiver และ StoreCloseParitySql.psm1 เป็นชุดเดียวกัน; สำหรับ 005 ตรวจ SHA-256 ของตัว processor ใหม่กับ configuration ที่ติดตั้งจริงแล้วปรับ hash ให้ตรงก่อนเปิด poller. ตรวจ Preview และค่า backupCapacity โดยไม่สั่ง Apply ทดสอบบนฐานจริง.
