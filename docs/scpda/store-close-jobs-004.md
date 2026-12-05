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

ใช้ร่วมกันกับ 001, 004 และ 005 ภายใต้กติกาผลัดของแต่ละสาขา Preview แสดงเลขและประเภทใบพร้อม เหตุผลของใบรอผลัด/อัปโหลด และใบที่ต้องตรวจเพิ่ม คิว Apply ตรวจรายการใหม่บน POS1 ก่อนสำรอง และตรวจอีกครั้งในธุรกรรมหลังอัปโหลดบิลพร้อมจากทะเบียนขาย ปิดทั้งรอบเมื่อ Ada ต้องอ่านรายการที่อยู่นอกขอบเขตรอบที่ยืนยันได้ เพราะ stored procedure รายวันอ่านตามสาขาและวันธุรกิจ

- Ada เก็บคู่บรรทัด Void สถานะ 4 ไว้และตั้งสถานะประมวลผลบรรทัดหลังจบงาน สินค้าในคู่ที่ยกเลิกไม่ลง Stock Card รายการขาย/คืนที่เหลือลงบัญชีตามชนิดเอกสาร ตัวอย่างย้อนหลังสาขา 004 วันที่ 3 ธ.ค. พบ Stock Card ของสินค้าที่ขายจริง และไม่มี Stock Card ของรหัสที่มีเฉพาะบรรทัด Void
- สินค้าที่เป็นส่วนประกอบแต่ขายเดี่ยว สถานะชุด 2 ลงสต๊อกตามรหัสสต๊อกของรายการนั้นเอง ตัวชุดสถานะ 3 ใช้ APdtSet ของสาขา ค่า 2 ลงส่วนประกอบตามจำนวนต่อชุด และลงรหัสของตัวชุดด้วยเมื่อรหัสนั้นเปิดควบคุมสต๊อก ค่า 1 ตัดจากบรรทัดขายเท่านั้น ส่วนประกอบที่จ่ายจากเอกสารแยกมีรอบของตนเอง หลักฐานสาขา 004 วันที่ 27 พ.ย. พบชุดที่ตัวแม่ปิดควบคุมสต๊อก มี Stock Card เฉพาะ 3 ส่วนประกอบ ค่า APdtSet ที่อ่านจากระบบจริงคือ 004/005 เท่ากับ 2 และ 001 เท่ากับ 1
- ใบเสร็จย่อประเภท 3 ใช้เลขบิลเดิมอ้างอิง เก็บรหัสลูกค้าและชื่อ/ที่อยู่จากทะเบียนลูกค้าบนหัวบิล ใช้ ACstDef เมื่อหัวบิลยังไม่มีรหัส หลักฐาน 004 ช่วง 20 พ.ย.–4 ธ.ค. พบใบย่อขายที่ประมวลผลแล้ว 1,673 ใบ และใบคืน 8 ใบที่ชื่อ/ที่อยู่ตรงกับทะเบียนและอ้างเลขเดิม ใบกำกับแยกประเภท 2 ที่พบมีเลขอ้างอิงอีกเลขและข้อมูลลูกค้าตรงกันใน TACTVatHD ให้ตรวจแยกก่อน Apply หากใบมีข้อมูลลูกค้าที่จับคู่ทะเบียนไม่ได้หรือมีเอกสารภาษีแยก
- หลักฐานกฎการตัดสต๊อกมาจาก Ada Source_SQL ของ STP_DOCxTPSTSalDT1Day, STP_DOCxTPSTSalDT9Day, STP_DOCxTACTVatDT1 และ STP_DOCxTACTVatDT9 ที่ SHA-256 ตรงกันทั้งสามสาขา เทียบกับหัวบิล บรรทัด และ Stock Card ที่ลงแล้ว ผล Apply คืนเลขใบ ยอดเอกสาร และจำนวน Stock Card ต่อใบ ช่องยอดรวมของใบคืนอิงเครื่องหมายจากหัวบิล Ada

### Branch 001 immediate requests

On SC_001, register \SCStoreClose001QueueReceiver as SYSTEM, with a one-minute repeat and
IgnoreNew. Install the receiver and its pinned SQL in the private queue-receiver folder under
C:\ProgramData\SCRelayWizard\001. The launcher reads the existing machine-bound 001 profile and key.
It shares the protected receipts directory and relay mutex. The separate \SCRelayWizard-001 task
remains at 21:10 and uses Invoke-StoreClose001Nightly.ps1 as its installed
Invoke-NightlyStoreRelay.ps1 action. The 21:10 task submits or looks up the business-day job and
coordinates Morning. The receiver alone claims Store Close jobs. When it delivers a successful
manual Apply before the scheduled start, it lets the same coordinator write the same date state and
start Morning once.

Submit Preview at /api/store-close-jobs-001 using branch 001 and the Thai business date. Use the
returned job ID for all calls. Preview exposes ready and review counts, register uploads and their
reason counts, and the open POS count even if no bill belongs to an open shift. An explicit confirmed
Apply can be queued while shifts are open. HTTP 202 with waitingFor=shifts_open or
waitingFor=register_uploads_pending means queued on the same job. The receiver will only claim that
Apply after its local Ada verification shows all POS shifts closed, no unready register uploads and a
clear central buffer. The verified Ada processor imports closed register uploads that are ready. The processor checks the live state again, including the shift guard inside
the write transaction. A leased or completed Apply retains its identity on duplicate submission.

After completed, use the Morning result from the coordinator's state to prepare the Retail snapshot
with reuseSyncRunId. This reuses the completed Full Sync when the nightly and explicit requests refer
to the same Store Close rather than starting another. Compare the exported files to that snapshot.
