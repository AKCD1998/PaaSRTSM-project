# เชื่อม StockDay กับ Codex Cloud

คีย์นี้ใช้เรียกข้อมูลที่เว็บแอดมินอ่านผ่าน backend กลาง ผู้ดูแลเลือกหมวดและวันหมดอายุได้ อายุสูงสุด 90 วัน เก็บเฉพาะ SHA-256 ของคีย์สุ่มขนาด 256 บิตในฐานของร้าน ทุกคำขอตรวจสถานะคีย์กับฐานเดียวกัน การถอนมีผลกับคำขอใหม่ทันที งานอ่านที่ผ่านการตรวจไปแล้วอาจทำงานต่อจนเสร็จ

## เตรียม environment ส่วนตัว

ใน **Settings → Codex Cloud → Environments → เลือก environment → Edit** ตรวจ **Privacy → Who can use → Only me** ใช้ environment เดิม เลือก **Restricted HTTP** และอนุญาต `paasrtsm-project.onrender.com` โดยคงโดเมนที่งานเดิมของ environment นี้ จำเป็นต้องใช้

เลือก **Network secret / HTTP secret** ชื่อ `SC_STOCKDAY_READ_KEY` และระบุ **Allowed domains** เป็น `paasrtsm-project.onrender.com` เพียงโดเมนเดียว หากมีชื่อนี้อยู่แล้วให้ตรวจเจ้าของและจุดประสงค์ก่อนหมุนคีย์ หากเลือกให้เจ้าของบัญชีเป็นผู้ใส่ค่า ให้ผูก Personal vault เฉพาะ environment ของงาน

Codex Cloud ส่งค่าจริงผ่าน HTTPS proxy ให้โดเมนที่ตั้งไว้ ใน shell ของงานมีเพียงค่าแทนสำหรับส่งใน header คง proxy และ TLS ของ environment ไว้ บันทึกและ **Publish/Republish** แล้วเริ่มรอบทดสอบใหม่จาก environment รุ่นนั้น [OpenAI Docs – Cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environments)

## ออกคีย์เมื่อ backend รุ่นนี้ขึ้นใช้งานแล้ว

รันจากเครื่องของเจ้าของบัญชีโดยใช้ PowerShell ที่ไม่มีการเก็บประวัติหรือซิงก์คลิปบอร์ด เปิดช่อง Value ของ Network secret ให้พร้อมก่อนออกคีย์

```powershell
$areas = 'inventory','sales','ordering','catalog','customers','documents','operations'
.\scripts\manage_stockday_read_key.ps1 -Action Create -Name 'StockDay Cloud reader' -Areas $areas -Days 30
```

สคริปต์ถามบัญชีแอดมิน ล็อกอินผ่าน HTTPS และใช้ session กับ CSRF เพื่อออกคีย์ คีย์เต็มส่งกลับครั้งเดียว สคริปต์แสดง ID และวันหมดอายุ แล้ววางคีย์ในคลิปบอร์ดของเครื่อง วางในช่อง **Value** และกดบันทึก กลับมาที่ PowerShell แล้วกด Enter เพื่อล้างค่านั้นจากคลิปบอร์ด หากบันทึกไม่สำเร็จ ใช้ ID ถอนคีย์ที่ค้างก่อนออกใหม่

| หมวด | ตัวอย่างข้อมูล |
| --- | --- |
| inventory | สต็อกทุกสาขา ย้อนหลัง ต้นทุน ผลนับ ล็อต และ Shopee 004 |
| sales | ยอดขาย การเคลื่อนไหวสินค้า เป้าหมาย สินค้าโฟกัส และรายชื่อพนักงาน |
| ordering | ใบรับสินค้า คำสั่งและคำขอระหว่างสาขา |
| catalog | หมวดสินค้า คิวตรวจคำจัดประเภท และพจนานุกรมสารสำคัญ |
| customers | รายชื่อสมาชิก ประวัติซื้อ สถานะซิงก์ และพรีออเดอร์รวมข้อมูลแนบ |
| documents | คลัง ข.ย.9 ทะเบียนพิมพ์ และเอกสาร จภก.1 |
| operations | สถานะซิงก์ ประวัติรอบส่ง แอปบริษัท และข้อมูลเครื่อง POS ตามที่แอดมินเห็น |

การเปิดครบเจ็ดหมวดให้รอบงานใน environment นี้ อ่านข้อมูลลูกค้าและพนักงานได้ งานที่ต้องการเพียงสต็อกสามารถใช้คีย์อีกตัวที่มีเฉพาะ `inventory` ได้ ทุกหมวดยังคงใช้ feature flag และข้อมูลต้นทางเดียวกับหน้าเว็บ

## ทดสอบจาก Cloud โดยแสดงเฉพาะสถานะ

ใช้ shell ในงานที่รันบน **Cloud environment ที่ตั้งค่าไว้** โฮสต์นี้คือ backend ของร้าน ส่วน `sc-stockday-ordering.onrender.com` ให้บริการหน้าเว็บ

```sh
base=https://paasrtsm-project.onrender.com
curl --silent --show-error --max-time 30 --output /dev/null --write-out 'catalog %{http_code}\n' \
  -H "X-SC-Read-Key: ${SC_STOCKDAY_READ_KEY:?missing network secret}" "$base/api/automation/read-catalog"
curl --silent --show-error --max-time 90 --output /dev/null --write-out 'stock %{http_code}\n' \
  -H "X-SC-Read-Key: ${SC_STOCKDAY_READ_KEY:?missing network secret}" "$base/api/admin/branch-stock?limit=1"
```

คาดหวัง `200` ทั้งคู่ ขอ `GET /api/automation/read-catalog` เพื่อดู `areas` และ `routes` ของคีย์นั้น แต่ละรายการมี method และ path ที่ใช้ได้จริง สองรายงานที่รับตัวกรองผ่าน POST คือ movement trace และตรวจชื่อพ้องเป็นชุด ทั้งคู่เป็นคำขออ่านผล ข้อมูลคำขอสินค้าบางรายการต้องเพิ่ม `X-SC-Read-Branch: 001` ตามสาขาที่เลือก ใช้รหัสสาขาที่เปิดใช้งาน

คีย์นี้ใช้กับเส้นทางใน catalog เท่านั้น ระบบล็อกอิน การสวมเซสชันของบุคคลอื่น การอนุมัติ แก้ไข ส่งงาน พิมพ์จริง และออกคีย์ต่ออยู่ภายนอกขอบเขต รายงานบางหน้าให้ URL ชั่วคราวสำหรับอ่านไฟล์แนบ ถ้าต้องเปิดไฟล์ ให้ใช้ URL นั้นในคำขอใหม่โดยไม่แนบ header คีย์ของร้าน บางเมนูปลายทางเป็นระบบอื่นหรือเป็นฟังก์ชันที่ backend ปัจจุบันยังไม่รองรับ เช่น recent-events ของหน้าประวัติซิงก์

HTTP 401 หมายถึงไม่มีคีย์ที่ใช้งานได้ (รวมถึงกรณีส่ง cookie ควบคู่กับคีย์) 403 หมายถึงเส้นทางหรือหมวดอยู่นอกสิทธิ์ 429 หมายถึงใช้เกิน 60 คำขอต่อนาทีต่อคีย์ ให้รอตาม Retry-After 503 อาจเกิดจากระบบตรวจสิทธิ์หรือแหล่งข้อมูลไม่พร้อม ตรวจ request ID โดยไม่บันทึกคีย์ คำค้น หรือข้อมูลลูกค้าลง log งาน

## หมุนหรือถอนคีย์

```powershell
.\scripts\manage_stockday_read_key.ps1 -Action List
.\scripts\manage_stockday_read_key.ps1 -Action Revoke -KeyId '<ID จาก List>'
```

เมื่อต้องหมุนคีย์ตามปกติ ให้ออกคีย์ใหม่ อัปเดต Network secret ทดสอบรอบ Cloud ใหม่ แล้วถอนคีย์เก่า ถ้าสงสัยว่ารั่ว ให้ถอนคีย์เดิมทันที รายการคีย์บอกผู้สร้าง ผู้ถอน เวลาใช้ล่าสุด และวันหมดอายุ ประวัติการอนุญาตอ่านอยู่ใน `public.audit_logs` ที่ `action='automation.read.admission'` โดยบันทึก ID คีย์ รูปแบบเส้นทาง และ request ID

การตั้งเวลาเป็นอีกขั้นหนึ่ง เลือกงานที่รันบน Cloud และอาศัยเฉพาะ API นี้กับข้อมูลที่เข้าถึงได้บน Cloud งานเดิมที่ยังชี้เครื่องหรือไฟล์ในเครื่องยังต้องใช้เครื่องนั้น ข้อมูลที่แอปอ่านได้ขึ้นกับรอบซิงก์ของสาขา [OpenAI Docs – Scheduled tasks](https://developers.openai.com/codex/app/automations)
