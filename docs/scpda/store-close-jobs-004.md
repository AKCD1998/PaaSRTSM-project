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
