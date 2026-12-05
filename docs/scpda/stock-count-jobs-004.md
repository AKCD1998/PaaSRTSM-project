
# StockCount 004 / 001 Retail

## Production target

- SERVER004\SQLEXPRESS / AdaAcc, branch 004, warehouse 001 Retail, count month 2026-12.
- Task \SCStockCount004 runs every minute as SYSTEM and only claims queued requests for this branch. Use a Gregorian ISO start boundary when registering the task on a Thai Windows desktop. IgnoreNew prevents overlap. The existing Morning task and Store Close Relay have their own schedules and credentials.
- Store the separate STOCK_COUNT_004_JOB_RECEIVER_KEY and STOCK_COUNT_004_RETAIL_UPLOAD_KEY encrypted in the task account's profile. Keep STOCK_COUNT_004_JOB_SUBMIT_KEY in the authorized Chavit environment or fetch that single value in memory from the Render service. Never include key values in jobs, URLs or receipts.
- Run Preflight on the identified node and Install from the audited SQL. The Ada operator must be a valid configured user. The procedure writes only unapproved count header and detail rows. A marked pilot must use one row and have zero difference against the current warehouse balance.

## Close and prepare

For the real count follow the branch workflow after the last related shift is closed. Wait for the separately queued Store Close Relay result. In Chavit send POST /api/stock-count-jobs-004/prepare with requestId set to a new UUID. Poll GET /api/stock-count-jobs-004/{jobId}. A successful prepare finishes with status previewed, preview.status snapshot_ready and syncRunId. Only for recovery of an already verified same-day Morning run use reuseSyncRunId. The two times are distinct. Morning sends the existing Ada data and the snapshot then reads the Retail Stock Card.

Use GET /api/stock-count-jobs-004/snapshot/{syncRunId} for the immutable source and summary. The authenticated format=xlsx or format=pdf download accepts category=common, normal or pharmacy. The unfiltered XLSX includes a review tab. Confirm main category exceptions, item count, printed page count and count-sheet order before distributing. The worker can take approved-subtypes.json in its protected folder. Each object has sku, barcode, category and subtype. Use an approved sheet as evidence, require SKU and barcode to match exactly, and fill a missing subtype only when the main category agrees. Retain the source catalogue value when already present.

## Return counts to Ada

Make a copy of the issued workbook. Preserve the original run and worksheet title, text codes and barcodes, and F. Fill confirmed count totals in H, including explicitly confirmed zero. Blank H rows are held. Submit only the reviewed XLSX as the raw body with application/vnd.openxmlformats-officedocument.spreadsheetml.sheet to POST /api/stock-count-jobs-004?runId={syncRunId}. Request headers use X-Stock-Count-Job-Key.

After the same job passes Preview, authorize save by posting confirmUnapproved=true and the exact sourceSha256 to /api/stock-count-jobs-004/{jobId}/authorize-save. Poll back the same job. Verify scope, document number, saved row count and approved=0. Send the result to the manager for approval. If an Apply lease expires or its receipt needs review, inspect the local receipt and Ada document by job remark before deciding how to recover. An Apply with unresolved receipt is never claimed for execution again.

Use pilot=1 only in a designated test with | [TEST] at the end of A1. The only row must have its H identical to F and pass the test for zero adjustment on the live warehouse balance. A TEST leaf calls the same writer and returns the ordinary draft document number, with TEST in the document remark.
