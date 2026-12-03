# ฝึกสร้าง API อ่านสต็อกสาขาสำหรับแอดมิน

## 1. ดูคำขอที่หน้าเว็บส่ง

เปิดหน้า [สต็อกสาขา](https://sc-stockday-ordering.onrender.com/#/branch-stock) ด้วยบัญชีของตัวเอง กด F12 → Network → Fetch/XHR แล้วค้นหาสินค้าหนึ่งรายการ คลิกคำขอ `branch-stock?` ดู **Headers** เพื่ออ่าน URL และดู **Response** เพื่ออ่านข้อมูลที่ตารางได้รับ

`#/branch-stock` ให้เบราว์เซอร์เปิดหน้าสต็อก ส่วนข้อมูลตารางมาจาก HTTP `GET /api/branch-stock` ที่ backend กลาง หน้าเว็บส่ง `stockView=hourly004-shopee` เพื่อขอมุมมองสต็อกที่ใช้แสดงสาขา 004

## 2. สร้างทางเข้าสำหรับแอดมิน

โจทย์คือให้โปรแกรมที่ล็อกอินด้วยบัญชีแอดมินขอรายการสินค้า จำนวนคงเหลือรายสาขา และเวลาซิงก์ได้ ตัวอย่างคำขอหนึ่งหน้าคือ `GET /api/admin/branch-stock?search=DEMO&limit=1&offset=0`

- `GET` หมายถึงขออ่านข้อมูล
- `search` ค้นหาบางส่วนของรหัสสินค้า ชื่อไทย ชื่ออังกฤษ หรือบาร์โค้ด เว้นได้เมื่อต้องการดูสินค้าทั้งหมด
- `limit` คือจำนวนแถวสูงสุดที่ขอต่อครั้ง ค่าเริ่มต้น 25 เลือกได้ตั้งแต่ 1 ถึง 10,000
- `offset` คือจำนวนแถวที่ให้ข้าม เริ่มที่ 0 ผลเรียงตามรหัสสินค้า เมื่อขอหน้าละ 25 ให้ใช้ 0, 25, 50 ตามลำดับ

เปิด [โค้ดเส้นทาง](../apps/admin-api/src/routes/branch-stock.js) แล้วค้นหา `"/admin/branch-stock"` Express ทำงานตามลำดับที่เขียนไว้

```js
router.get(
  "/admin/branch-stock",
  requireAuthMiddleware,
  requireRoleMiddleware("admin"),
  (req, res, next) => listBranchStock(req, res, next, STOCK_VIEW_SHOPEE, 10000),
);
```

[server.js](../apps/admin-api/src/server.js) ติดตั้ง router นี้ใต้ `/api` จึงได้ URL เต็มเป็น `/api/admin/branch-stock` ตัวตรวจแรกอ่านคุกกี้ที่เซิร์ฟเวอร์ออกให้หลังล็อกอิน ตัวถัดไปอ่านบทบาทจากเซสชัน ทั้งสองตัวทำงานก่อนอ่านสต็อก

ตามไปที่ `listBranchStock` ในไฟล์เดียวกัน ฟังก์ชันนี้ตรวจ `limit` และ `offset` แล้วส่งคำค้นเป็นพารามิเตอร์แยกจากข้อความ SQL จากนั้นอ่านแถวจาก PostgreSQL ที่รับข้อมูลซิงก์ เรียกวิธีคำนวณยอดเดียวกับหน้าสต็อก และใช้ `res.json(...)` ส่งผลกลับ ทางเข้าสำหรับแอดมินเลือกมุมมองของหน้าเว็บให้อัตโนมัติ

## 3. ลองด้วยข้อมูลฝึกในเครื่อง

เปิด PowerShell ในโฟลเดอร์ backend ที่มีไฟล์คู่มือนี้อยู่ใต้ `docs` แล้วรันคำสั่งต่อไปนี้ ชุดทดสอบเปิด Express และส่งคำขอ HTTP ผ่านระบบล็อกอินจริง โดยใช้บัญชีและสต็อกจำลองในหน่วยความจำ ถ้าเพิ่ง checkout ลงเครื่องใหม่ ให้ติดตั้ง dependency ด้วย `npm ci` ก่อน

```powershell
node --test --test-name-pattern="admin branch stock" tests/branch_stock_routes.test.js
```

อ่านบรรทัดที่ขึ้นต้นด้วย `GET` คำขอทั้งสองค้นหา `demo` เหมือนกันและเจอสินค้า 2 รายการ เมื่อกำหนด `limit=1` เซิร์ฟเวอร์จะคืนทีละรายการ

| คำขอ | สินค้าที่ได้รับ | จำนวนที่ตรงคำค้นทั้งหมด |
| --- | --- | --- |
| `search=demo&limit=1&offset=0` | `DEMO-01` | 2 |
| `search=demo&limit=1&offset=1` | `DEMO-02` | 2 |

ถ้าเลือกดูเฉพาะช่องที่ใช้ทำตาราง ผลของคำขอที่สองจะอ่านได้แบบนี้ หน่วยของจำนวนคงเหลือมาจาก `unit` ของสินค้านั้น

```json
{
  "records": [
    {
      "productCode": "DEMO-02",
      "unit": "กล่อง",
      "qtyBranch001": 5,
      "qtyBranch004": 2,
      "qtyTotalAllBranches": 7
    }
  ],
  "pagination": { "limit": 1, "offset": 1, "total": 2 }
}
```

**ลองแก้เอง** เปิด [ชุดทดสอบ](../tests/branch_stock_routes.test.js) ค้นหา `const query = { search: "demo"` ลองเปลี่ยน `offset` จาก 1 เป็น 0 แล้วรันอีกครั้ง สังเกตว่าค่าจริงต่างจากค่าที่ชุดทดสอบคาดไว้ตรงไหน จากนั้นเปลี่ยนค่าที่คาดในหน้าเดียวกันเป็น `offset: 0` และ `["DEMO-01"]` แล้วรันให้ผ่านอีกครั้ง

## 4. เรียกจาก PowerShell ด้วยบัญชีแอดมิน

ใช้ตัวอย่างนี้เมื่อมี backend ที่รันโค้ดรุ่นนี้และตั้งค่าบัญชีแอดมินกับฐานข้อมูลแล้ว ตัวแปร `$api` เป็นที่อยู่ของ backend ตัวอย่างใช้พอร์ตเริ่มต้นในเครื่อง เมื่อเรียกเครื่องอื่นให้ใช้ที่อยู่ HTTPS ของ backend นั้น

```powershell
$api = 'http://127.0.0.1:3001'
$account = Get-Credential -Message 'บัญชีแอดมินของ backend ที่จะเรียก'
$null = Invoke-RestMethod -Method Post -Uri "$api/admin/auth/login" -ContentType 'application/json' -SessionVariable stockSession -Body (@{
    username = $account.UserName
    password = $account.GetNetworkCredential().Password
} | ConvertTo-Json)

$term = [uri]::EscapeDataString((Read-Host 'คำค้น เช่น รหัสสินค้า'))
$result = Invoke-RestMethod -WebSession $stockSession -Uri "$api/api/admin/branch-stock?search=$term&limit=5&offset=0"
$result.records | Select-Object productCode, productNameThai, unit, qtyBranch001, qtyBranch004, qtyTotalAllBranches, syncedAt
$result.pagination
```

`-SessionVariable` เก็บคุกกี้จากการล็อกอิน และ `-WebSession` ให้ส่งคุกกี้เดิมไปกับคำขออ่านสต็อก เปลี่ยนเป็น `offset=5` เพื่อดูหน้าถัดไป หรืออ่าน `$result | ConvertTo-Json -Depth 8` เพื่อดู JSON ทั้งก้อน

### อ่านผลลัพธ์

| HTTP | สิ่งที่เกิดขึ้น |
| --- | --- |
| `200` | อ่านสำเร็จ รายการอยู่ใน `records` และจำนวนที่ตรงคำค้นทั้งหมดอยู่ใน `pagination.total` ถ้าไม่มีสินค้าตรงคำค้นจะได้ `records: []` |
| `400` | ค่าของ `limit` หรือ `offset` ใช้งานไม่ได้ อ่านเหตุผลใน `message` |
| `401` | เซิร์ฟเวอร์ต้องการให้ล็อกอิน หรือเซสชันหมดอายุ |
| `403` | ล็อกอินแล้ว แต่บัญชีไม่มีบทบาท `admin` |

จำนวนสาขา 004 อาจเป็น `null` เมื่อระบบยังยืนยันยอดไม่ได้ ให้แสดงว่า “รอตรวจ” และเก็บความต่างจากจำนวน 0 ไว้ ตรวจ `stock004.basis` ของสินค้าและ `shopeeStock004.status` ของผลลัพธ์เมื่อต้องการดูที่มาของยอด
