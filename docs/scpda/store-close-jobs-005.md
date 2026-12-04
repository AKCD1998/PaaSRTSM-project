# ประมวลผลรวมสาขา 005 จาก Edit Chavit

งานนี้ใช้คิวของตัวเองบน StockDay สำหรับ POS1 `POSSRV` และฐาน `POSSRV\SQLEXPRESS / AdaAcc` ใช้สัญญาเดียวต่อสาขาและวันที่งาน กดส่งซ้ำได้เลขงานเดิม คิวผลนับ Excel ใช้ API เดิมของมัน

## สถานะรุ่นนี้

- Preview แสดงยอดบิลกลาง บิลรอนำเข้า และ `registerBillsOpenShift` ซึ่งคือบิลชำระแล้วที่อยู่ในผลัดเปิด (`1/1`) ตัวประมวลผลนำเข้าเฉพาะผลัดที่ปิดและพร้อม (`2/1`) และรายงาน `registerBillsSkipped` จากการรันจริง ถ้าไม่รู้สถานะผลัดหรือพบข้อมูลพักในฐานกลางจะพักงาน
- ถ้าไม่มีบิลพร้อม จะตรวจชุดสำรองจริงและคืน `no_eligible_bills` สำหรับปรับสต๊อกและรวมยอดเอกสาร งานจะแสดงจำนวนบิลที่ข้าม และเปิด Preview ใหม่หลังบิลพร้อมได้ ผล Apply ก่อนหน้าจะอยู่ใน `priorApplyReceipts`
- `Invoke-AdaStoreClose005.ps1` เรียก SQL เดิมของ Ada สำหรับใบย่อขาย/คืนปกติใน 005 / 001 และสร้าง full backup แบบ copy-only พร้อมตรวจ checksum ตัวเรียกส่งจำนวนบิล แถว Stock Card และรหัสคลังกลับด้วย
- ทดสอบใบขายจริง 31 ใบจากฐานสำเนาก่อนการประมวลผลวันที่ 4 ธ.ค. 2569 โดยเทียบกับผลรันคำสั่งอ้างอิงจาก Trace ในสำเนาอีกชุด ผลที่เทียบตรงกันคือหัวบิลและยอดชำระ 31 ใบ บรรทัดขาย 72 แถว Stock Card 70 แถว ยอด Retail 6,876 รหัส และ cache ยอดรออนุมัติ 3,466 รหัส
- ทดสอบบิลคืนจริงวันที่ 2 ธ.ค. 2569 จำนวนหนึ่งใบ โดยย้อนเฉพาะสถานะและสต๊อกที่เกี่ยวข้องใน transaction บนสำเนา เทียบ Stock Card ยอดคลัง สถานะ และข้อมูลผู้ซื้อกับผลบันทึกเดิมของ Ada แล้ว rollback การทดสอบ กรณีนี้ใช้ผลหลังรันจริงที่เก็บในฐานเป็นตัวเทียบ ส่วนสถานะก่อนรันเป็นสถานะที่สร้างคืนจากหลักฐาน ทดสอบชุดผสม 31 ขาย + 1 คืนใน transaction ที่สร้างขึ้นในสำเนาแล้วผ่านเช่นกัน
- ชุดทดสอบคิวผ่าน 7 tests รวมรัน PowerShell → native Ada SQL บนสำเนาจริงและตรวจ backup กับ SQL ก่อนคืนสถานะ completed บิล 31 ใบ, Stock Card 70 แถว และสินค้าที่เปลี่ยนยอด 66 รหัส
- รุ่นนี้ยังไม่เปิด Apply บน POS1 ใช้ LocalDB 15 (compatibility 100) สำหรับรันผลจริง ส่วน POS1 `10.50.1600.1` (compatibility 80) ตรวจสคริปต์ผ่าน `SET PARSEONLY ON` ด้วยบัญชีอ่านอย่างเดียว ยังรอทดสอบรันจริงด้วย identity ที่จะใช้กับ Relay บน SQL รุ่นสาขา เคสเอกสารภาษีเต็มรูป บิลนอกคลังปกติ สินค้าชุด และสถานะค้างครึ่งทางจะหยุดก่อน commit การเคลื่อนไหว

## API สำหรับ Chavit และ Receiver

ใช้ header `X-Store-Close-Key` สำหรับ Preview เมื่อยังไม่มีคีย์เฉพาะ ให้ Chavit ใช้ secret `STOCK_COUNT_005_JOB_SUBMIT_KEY` ที่ตั้งไว้แล้ว และใช้คีย์ผู้รับเดิมสำหรับฝั่ง POS1 ผ่าน header ใหม่นี้ คีย์เดิมส่งงาน Preview และอ่านผลได้ ส่วน Apply ต้องมีคีย์ใหม่สองตัวที่ต่างจากคีย์เดิมและต่างกันเองผ่าน `STORE_CLOSE_005_SUBMIT_KEY` และ `STORE_CLOSE_005_RECEIVER_KEY` คีย์ต้องยาวอย่างน้อย 32 อักขระ และต้องผ่าน migration `099_add_store_close_jobs_005.sql` ก่อนรับงาน

| ผู้เรียก | คำขอ | ผล |
| --- | --- | --- |
| Chavit | `POST /api/store-close-jobs` พร้อม `{"branchCode":"005","businessDate":"2026-12-04"}` | เลขงาน ใช้วันที่ธุรกิจในเวลาไทย |
| Chavit | `GET /api/store-close-jobs/:id` | สถานะและผลจาก POS1 |
| Chavit | `POST /api/store-close-jobs/:id/authorize` พร้อม `{"confirm":true}` | ส่ง Apply เมื่อผู้ใช้สั่ง, Preview ของวันนี้พบตัวเรียกที่ผ่านการตรึง และเปิด `STORE_CLOSE_005_ENABLE_APPLY=true` แล้ว |
| Chavit | `POST /api/store-close-jobs/:id/recheck` | ตรวจใหม่เมื่อ Preview จบ งานหยุดก่อนเขียน หรือ Apply สำเร็จแต่รายงานบิลผลัดเปิดที่ข้ามในวันนี้ |
| POS1 | `POST /api/store-close-jobs/claim` | รับงานด้วย lease |
| POS1 | `POST /api/store-close-jobs/:id/complete` | คืนผลตาม jobId, phase และ lease เดิม |

## Receiver บน POS1

วาง `Receive-StoreClose005.ps1` และ `StoreClose005.psm1` ไว้คู่กัน ใช้ Windows identity ของงานและกำหนดคีย์ฝั่ง Receiver ในเครื่อง จากนั้นเรียกแบบ Preview โดยไม่ส่ง `-EnableApply`

```powershell
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\Receive-StoreClose005.ps1
```

เพิ่ม `-CheckOnly` เมื่อต้องการอ่านสถานะจาก SQL ของ POS1 โดยตรง โหมดนี้คืน JSON โดยไม่ติดต่อ StockDay ค่า `registerBillsAwaitingUpload` คือบิลชำระแล้วที่ยังไม่เข้าฐานกลาง ค่า `registerBillsNotReady` คือส่วนที่ยังไม่พร้อม ส่วนต่างระหว่าง `registerBillsNotReady` กับ `registerBillsOpenShift` คือจำนวนที่ยังอธิบายด้วยผลัดเปิดไม่ได้ คิวจะพักเมื่อพบส่วนต่างดังกล่าว Preview จาก Receiver รุ่นเดิมยังใช้เกณฑ์เดิม

ตัวเรียก `Invoke-AdaStoreClose005.ps1` ต้องวางคู่กับ `Close-Store005-ObservedSales.sql` และรับ `-BusinessDate` ชนิด `DateTime` โดยใช้จังหวะตัดยอดที่สาขายืนยัน ตั้ง `STORE_CLOSE_005_ADA_OPERATOR` ให้เป็นรหัสผู้รับผิดชอบ และ `STORE_CLOSE_005_ADA_SQL_SHA256` เป็น hash ของ SQL ที่ผ่านการตรวจ ตัวเรียกตรวจยอดคลัง Stock Card สถานะ และข้อมูลใบเสร็จก่อน commit ส่วน Receiver ตรวจซ้ำร่องรอย SQL backup กับ log รวมใบเสร็จในฐานเดียวกัน

งาน Apply ต้องเปิด `-EnableApply` พร้อม `-ProcessorScript` เป็นพาธไฟล์ PowerShell ใน POS1 และ `-ProcessorSha256` ของไฟล์ที่ตรวจแล้ว ตัวรันจำกัดปลายทาง SQL ไว้ที่เครื่องและฐานที่ยืนยัน ข้อมูลจากคิวเลือกคำสั่งหรือไฟล์บนเครื่องไม่ได้

ถ้าส่งผลกลับไม่สำเร็จ Receiver เก็บผลในโฟลเดอร์ `state` แล้วส่งผลเดิมซ้ำเมื่อเรียกใหม่ หากเครื่องหยุดระหว่างเขียนและยังไม่บันทึกผล คิวจะแสดง `needs_review` เมื่อ lease หมด และจะไม่ส่งงานเขียนเดิมไปประมวลผลอีก

## ทดสอบจากฐานสำเนา

- `tests/store_close_005_postgres.test.js` ทดสอบคิวและ PowerShell โดยตั้ง `STORE_CLOSE_005_FIXTURE_URL` ให้ชี้ไปที่ PostgreSQL แยก ตัวทดสอบตรวจชื่อฐานและบัญชีก่อนล้างข้อมูลคิวในฐานทดสอบ
- ตั้ง `STORE_CLOSE_005_ADA_COPY_DIRECTORY` เพิ่มเพื่อทดสอบ SQL และ backup จริงในสำเนาก่อนรอบวันที่ 4 ธ.ค. 2569 โดยต้อง restore ลง `(localdb)\SCStoreClose005Verify / AdaAccClose005Verify` ในไดเรกทอรีทดสอบที่ชื่อตรงกับตัวตรวจของ adapter
- `tests/helpers/Test-AdaClose005HistoricalReturn.ps1` ใช้สำเนาเดียวกันเพื่อตรวจบิลคืนย้อนหลัง มี transaction ครอบการเตรียมข้อมูลและการประมวลผลทั้งหมด และย้อนข้อมูลคืนเมื่อจบ เพิ่ม `-WithObservedSales` บนสำเนาก่อนประมวลผลเพื่อทวนคิวผสม 32 ใบ
