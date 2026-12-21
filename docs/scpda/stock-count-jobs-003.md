# Stock count and store-close relay for branch 003

POS1 is `POSSRV` at the branch 003 Tailscale endpoint `100.77.101.94`. Its SQL instance is `POSSRV\SQLEXPRESS`, database `AdaAcc`, warehouse `001 Retail`, and register headers `TSHD001` and `TSHD002`. SQL branch identity is checked before using the local instance. Branch 005 also uses the Windows name `POSSRV`.

## Deployment

- Render uses migration 105 and branch 003-only credentials. Apply is enabled independently for Store Close and Stock Count.
- Store Close uses `/api/store-close-jobs-003`. Stock Count uses `/api/stock-count-jobs-003` and uploads snapshots to `/api/sync/stock-count-snapshots-003`.
- Install the Store Close adapter and `Start-StoreClose003QueueReceiver.ps1` on POS1. Build the count assets using `scripts/build-stockcount003.ps1`, place them on POS1, then run `Run-StockCount003.ps1 -Mode Preflight` and `-Mode Install` under the scheduled-task identity. Each poller runs independently under SYSTEM and protects its receiver credentials with DPAPI.
- Prepare uses the existing `AdaPOS Sync (Branch 003) - Morning` task and verifies the finished branch-stock application. The snapshot is scoped to warehouse 001. Items without a confirmed main category remain available for review.
- Use scoped submit credentials from the Chavit execution environment. Missing categories and disagreements with an explicit product-name prefix go to review. Confirm one batch of reviewed main categories or subtypes with `POST /snapshot/:runId/confirm-catalog` on the stock-count queue route, using `{confirmed:true, preflightJobId, corrections:[{productCode,barcode,category,subtype}]}` after a successful catalogue preflight. Do this before issuing the final documents. Use the confirmed snapshot for the workbook and PDF and follow the stock-count document skill. Review the counted workbook before queuing it for Preview.
- For actual counting, after closing POS shifts, run Store Close then Morning again. A save authorization requires a completed Store Close for the business date with zero skipped bills plus a newer applied Morning and 003/001 snapshot. The receiver checks open shifts again. The counted workbook remains tied to the original issued snapshot. Column H carries the final count, including explicit zero. The generated draft stays unapproved.
## Catalogue reference and read-only preflight (001, 003, 004, 005)

On a prepared snapshot, use the branch's general StockCount submit key:

- `GET /snapshot/:runId/catalogue-reference` returns matching approved subtype evidence from historical issued sheets and archived issued workbooks across branches. Match uses SKU, barcode, unit and effective category; conflicting labels remain explicit. The response only includes products in the requested snapshot.
- `POST /snapshot/:runId/catalogue-preflight` with `{"requestId":"<uuid>"}` queues a read-only writer Preview for the entire snapshot, including category-review products. The persisted kind is `catalogue`; older receivers receive the existing count Preview shape. This job cannot be authorized for save. On failure, repeat the catalogue preflight with a new request ID after correcting the catalogue issue; the snapshot is not frozen by these jobs. Updated receiver modules preserve SQL catalogue exception rows.
- `POST /snapshot/:runId/confirm-catalog` with `confirmed: true`, `preflightJobId` of the successful catalogue job and the approved `corrections` array freezes catalogue choices once. Existing identical confirmations remain idempotent. Only submit actual count files after confirmation for the new flow. Existing issued archives remain bound to their original snapshot and workbook hash.

Preflight validates the entire live Ada catalogue via the installed writer in Preview mode. For an integrity issue that prevents identifying a row, the API reports the snapshot exception before enqueueing. Historical reference imports must be from previously approved/issued files, never inferred category proposals.
