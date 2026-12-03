# StockCount 005 · งานผลนับสามัญและเภสัชเก็บตกพร้อม Preview และบันทึกแบบยังไม่อนุมัติ

Pilot นี้รองรับไฟล์สามัญและเภสัชเก็บตกฉบับที่ตรวจแล้วของ **005 / 001 Retail / 2026-12** เท่านั้น ใช้ SHA-256 ของไฟล์ คีย์แถวและยอด H ตรงกับที่เปิด Preview บน POS1 ได้ 1,424 แถวและศูนย์ 36 สำหรับสามัญ ส่วนเภสัชเก็บตกมีแถวผลนับศูนย์หนึ่งแถว งานรับผลนับอยู่แยกจากสมุดยอดตั้งต้นและ Morning Sync

## ตั้งค่าฝั่ง StockDay API

ใช้ migration `098_add_stock_count_jobs_005.sql` และกำหนด SHA-256 ของไฟล์ฉบับที่ตรวจแล้วใน `STOCK_COUNT_005_REVIEWED_WORKBOOK_SHA256` สำหรับสามัญ และ `STOCK_COUNT_005_REVIEWED_CATCHUP_SHA256` สำหรับเภสัชเก็บตก ตั้งคีย์สุ่มคนละค่าความยาวอย่างน้อย 32 อักขระตามสิทธิ์ `STOCK_COUNT_005_JOB_SUBMIT_KEY` สำหรับ Edit Chavit และ `STOCK_COUNT_005_JOB_RECEIVER_KEY` สำหรับ POS1 ให้ส่งคีย์ผ่าน `X-Stock-Count-Job-Key` กับ endpoint ตระกูลนี้ เก็บคีย์ในที่ตั้งค่าส่วนตัวของแต่ละระบบ

| ขั้น | API | ผู้เรียก |
| --- | --- | --- |
| ส่งไฟล์เข้าคิว Preview | `POST /api/stock-count-jobs` · body เป็นไบต์ XLSX, `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | Edit Chavit |
| อ่านผลตามเลขงาน | `GET /api/stock-count-jobs/:id` | Edit Chavit |
| ขอให้สร้างใบยังไม่อนุมัติจากงานที่ Preview ผ่านแล้ว | `POST /api/stock-count-jobs/:id/authorize-save` · JSON `{ "sourceSha256": "<sha256>", "confirmUnapproved": true }` | Edit Chavit ตามคำสั่งผู้ใช้ |
| รับงานชั่วคราว | `POST /api/stock-count-jobs/claim` · JSON `{ "allowApply": false }` ในรอบ Preview | Receiver บน POS1 |
| ส่งผล SQL กลับ | `POST /api/stock-count-jobs/:id/complete` · JSON `{ "leaseId", "phase", "sourceSha256", "receipt" }` | Receiver บน POS1 |

ส่งไฟล์เดิมซ้ำจะได้ jobId เดิม รอ `status: previewed` และตรวจ `preview.groups[0]` ให้ `rows: 1424`, `explicitZeroRows: 36` สำหรับสามัญ หรืออย่างละ 1 สำหรับเภสัชเก็บตก และ `preview.documents` ว่าง เมื่ออนุมัติคำสั่งบันทึกตามสิทธิ์แล้ว ตรวจ `status: saved` กับ `result.documents` ว่ามีเลขใบจริงหนึ่งใบและ `approved: 0`

## รัน Receiver ที่ POS1

ให้บัญชี Windows ของ Receiver ใช้ Windows Integrated กับ `lpc:.\SQLEXPRESS / AdaAcc` และมี `EXECUTE` เฉพาะ `dbo.SCStockcount005_WriteDrafts` และตัวเขียนเก็บตก `dbo.SCStockcount005_WritePharmacyCatchup` แยกกัน ตั้งคีย์ฝั่ง Receiver ภายใต้บัญชีเดียวกับที่จะใช้รัน และกำหนด `STOCKCOUNT005_ADA_OPERATOR` เป็นรหัสผู้รับผิดชอบที่มีใน Ada

1. วาง `StockCount005Job.psm1`, `StockCount005Receiver.psm1`, `Receive-StockCount005.ps1` ไว้ด้วยกันบน POS1 ในโฟลเดอร์ที่บัญชีรันแก้ไขได้ตามสิทธิ์เดิม
2. เรียก `powershell.exe -NoProfile -File .\Receive-StockCount005.ps1` เพื่อดึงงาน Preview หนึ่งงาน หากคิวว่างจะคืน `idle`
3. หลัง jobId เดิม Preview ผ่านและคิวได้รับคำสั่งสร้างใบ เรียก `powershell.exe -NoProfile -File .\Receive-StockCount005.ps1 -AllowApply` ตัวรันบันทึกเฉพาะงานที่คิวเปิดสิทธิ์แล้ว และส่งเลขใบกลับเข้าคิว

การลองใหม่ให้ใช้ Excel และ jobId เดิม ถ้าผลกลับขาดหาย คิวจะปล่อย lease หลัง 2 นาทีให้ Receiver ทวนงานเดิม SQL เดิมคืนเลขใบเดิมเมื่อผลนับตรงกัน หากขึ้น `check_required` ให้ตรวจสถานะใบจริงก่อนอนุญาตให้ลองต่อ

ทดสอบ API และ PowerShell ผ่าน HTTP loopback กับ PostgreSQL แยกด้วย Excel จริงทั้งสองหมวด ส่วนเลขใบจาก integration test เป็นเลขจำลอง
