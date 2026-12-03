"use strict";
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { Pool } = require("pg");
const request = require("supertest");
const { createApp } = require("../apps/admin-api/src/server");
const { loadConfig } = require("../apps/admin-api/src/config");

const testUrl = process.env.STOCK_COUNT_JOB_TEST_URL;
const filePath = process.env.STOCK_COUNT_JOB_TEST_XLSX;
const catchupPath = process.env.STOCK_COUNT_JOB_TEST_CATCHUP_XLSX;
const runner = process.env.STOCK_COUNT_RECEIVER_TEST_SCRIPT;
const fileType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const path = "/api/stock-count-jobs";
const submitKey = "fixture-submit-key-005-file-ingestion";
const receiverKey = "fixture-pos1-job-receiver-key-005001";

function runReceiver(url, allowApply = false) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, RECEIVER_FIXTURE_URL: url + path, RECEIVER_FIXTURE_KEY: receiverKey,
      RECEIVER_FIXTURE_ALLOW_APPLY: allowApply ? "1" : "0" };
    const child = spawn("powershell.exe", ["-NoProfile", "-File", runner], { env, windowsHide: true });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", body => { out += body; });
    child.stderr.setEncoding("utf8").on("data", body => { err += body; });
    child.on("error", reject);
    child.on("close", code => {
      if (code !== 0) return reject(new Error("Fixture receiver failed: " + err));
      try { resolve(JSON.parse(out.trim())); } catch (problem) { reject(problem); }
    });
  });
}

test("Excel to POS1 preview and unapproved-save receipt through StockDay", { skip: !testUrl || !filePath || !runner }, async () => {
  const target = new URL(testUrl);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.username, "stockcount_fixture");
  assert.equal(target.pathname, "/stockcount_jobs_test");
  const db = new Pool({ connectionString: testUrl });
  const fixture = readFileSync(filePath);
  const sha = createHash("sha256").update(fixture).digest("hex");
  const catchup = catchupPath ? readFileSync(catchupPath) : null;
  const catchupSha = catchup ? createHash("sha256").update(catchup).digest("hex") : "";
  const migration = readFileSync(join(__dirname, "..", "migrations", "098_add_stock_count_jobs_005.sql"), "utf8");
  const config = loadConfig({
    NODE_ENV: "test", DATABASE_URL: testUrl, STOCK_COUNT_005_JOB_SUBMIT_KEY: submitKey,
    STOCK_COUNT_005_JOB_RECEIVER_KEY: receiverKey, STOCK_COUNT_005_REVIEWED_WORKBOOK_SHA256: sha,
    STOCK_COUNT_005_REVIEWED_CATCHUP_SHA256: catchupSha,
  });
  const { app } = createApp({ db, config });
  let server;
  try {
    await db.query("CREATE SCHEMA IF NOT EXISTS ingest");
    await db.query(migration);
    await db.query(migration);
    await db.query("TRUNCATE ingest.stock_count_jobs_005");
    server = await new Promise(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    const url = "http://127.0.0.1:" + server.address().port;
    const http = request(url);
    const submit = value => http.post(path).set("X-Stock-Count-Job-Key", submitKey).set("Content-Type", fileType).send(value);
    const query = id => http.get(path + "/" + id).set("X-Stock-Count-Job-Key", submitKey);
    const approve = id => http.post(path + "/" + id + "/authorize-save").set("X-Stock-Count-Job-Key", submitKey)
      .send({ sourceSha256: sha, confirmUnapproved: true });

    await http.post(path).set("Content-Type", fileType).send(fixture).expect(401);
    await http.post(path).set("X-Stock-Count-Job-Key", receiverKey).set("Content-Type", fileType).send(fixture).expect(401);
    await http.post(path + "/claim").set("X-Stock-Count-Job-Key", submitKey).send({}).expect(401);
    await submit(Buffer.from("another workbook")).expect(422);
    const queued = await submit(fixture).expect(201);
    const id = queued.body.jobId;
    assert.equal(queued.body.phase, "preview");
    assert.equal((await submit(fixture).expect(200)).body.jobId, id);
    await approve(id).expect(409);

    const preview = await runReceiver(url);
    assert.equal(preview.jobId, id);
    assert.equal(preview.status, "previewed", JSON.stringify(preview));
    assert.equal(preview.preview.groups[0].rows, 1424);
    assert.equal(preview.preview.groups[0].explicitZeroRows, 36);
    assert.deepEqual(preview.preview.documents, []);

    await approve(id).expect(200);
    assert.equal((await runReceiver(url)).status, "idle");
    const saved = await runReceiver(url, true);
    assert.equal(saved.jobId, id);
    assert.equal(saved.status, "saved", JSON.stringify(saved));
    assert.equal(saved.result.documents[0].documentNumber, "IU00526-999991");
    assert.equal(saved.result.documents[0].approved, 0);
    await approve(id).expect(200);
    assert.equal((await runReceiver(url, true)).status, "idle");
    const replay = await submit(fixture).expect(200);
    assert.equal(replay.body.result.documents[0].documentNumber, "IU00526-999991");
    assert.equal((await query(id).expect(200)).body.status, "saved");
    if (catchup) {
      const second = (await submit(catchup).expect(201)).body.jobId;
      assert.notEqual(second, id);
      const catchupPreview = await runReceiver(url);
      assert.equal(catchupPreview.jobId, second);
      assert.equal(catchupPreview.status, "previewed", JSON.stringify(catchupPreview));
      assert.equal(catchupPreview.preview.groups[0].rows, 1);
      assert.equal(catchupPreview.preview.groups[0].explicitZeroRows, 1);
      await approve(second).expect(409);
      await http.post(path + "/" + second + "/authorize-save").set("X-Stock-Count-Job-Key", submitKey)
        .send({ sourceSha256: catchupSha, confirmUnapproved: true }).expect(200);
      const catchupSaved = await runReceiver(url, true);
      assert.equal(catchupSaved.status, "saved", JSON.stringify(catchupSaved));
      assert.equal(catchupSaved.result.documents[0].approved, 0);
      assert.equal(catchupSaved.result.documents[0].documentNumber, "IU00526-999992");
    }
    assert.equal((await db.query("SELECT COUNT(*)::int AS total FROM ingest.stock_count_jobs_005")).rows[0].total, catchup ? 2 : 1);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.end();
  }
});
