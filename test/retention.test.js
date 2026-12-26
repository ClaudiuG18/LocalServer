const { test } = require("node:test");
const assert = require("node:assert/strict");

const { openDatabase } = require("../src/database/database");

const { DeviceRepository } = require("../src/repositories/device.repository");

const {
  TelemetryRepository,
} = require("../src/repositories/telemetry.repository");

const {
  DAY_MS,
  calculateCutoff,
  getRetentionReport,
} = require("../src/services/retention.service");

const NOW = Date.UTC(2026, 11, 26, 15, 30);

function setup(t) {
  const db = openDatabase(":memory:");

  t.after(() => db.close());

  const devices = new DeviceRepository(db);
  const telemetry = new TelemetryRepository(db);

  function insertSample(id, timestamp) {
    const device = {
      id,
      temp: 21.5,
      rawTemp: 21.5,
      hum: 60,
      setpoint: 22,
      calibTemp: 0,
      hyst: 0.5,
      relay: 0,
      sensorValid: true,
      lastUpdate: timestamp,
    };

    devices.upsert(device);
    telemetry.record(device);
  }

  return {
    db,
    insertSample,
  };
}

// =====================================================
// CUTOFF CALCULATION
// =====================================================

test("Retention cutoff is aligned to UTC midnight", () => {
  const expected = Date.UTC(2026, 11, 25);

  assert.equal(calculateCutoff(NOW, 1), expected);
});

// =====================================================
// INVALID CONFIGURATION
// =====================================================

test("Retention rejects invalid configuration", () => {
  assert.throws(() => calculateCutoff(NOW, 0), /Invalid retention period/);

  assert.throws(() => calculateCutoff(NOW, 1.5), /Invalid retention period/);

  assert.throws(() => calculateCutoff(-1, 730), /Invalid current timestamp/);
});

// =====================================================
// RETENTION BOUNDARY
// =====================================================

test("Retention includes only samples older than cutoff", (t) => {
  const { db, insertSample } = setup(t);

  const cutoff = calculateCutoff(NOW, 730);

  insertSample("Test1", cutoff - DAY_MS);

  insertSample("Test1", cutoff);

  insertSample("Test1", cutoff + DAY_MS);

  const report = getRetentionReport(db, NOW, 730);

  assert.equal(report.totalSamples, 3);

  assert.equal(report.eligibleSamples, 1);

  assert.equal(report.retainedSamples, 2);
});

// =====================================================
// MULTIPLE DEVICES
// =====================================================

test("Retention reports eligible samples per device", (t) => {
  const { db, insertSample } = setup(t);

  const cutoff = calculateCutoff(NOW, 730);

  insertSample("Living", cutoff - DAY_MS);

  insertSample("Coridor", cutoff - DAY_MS);

  const report = getRetentionReport(db, NOW, 730);

  assert.equal(report.eligibleSamples, 2);

  assert.deepEqual(report.devices, [
    { deviceId: "Coridor", count: 1 },
    { deviceId: "Living", count: 1 },
  ]);
});

// =====================================================
// DRY RUN PROTECTION
// =====================================================

test("Retention report does not delete database records", (t) => {
  const { db, insertSample } = setup(t);

  const cutoff = calculateCutoff(NOW, 730);

  insertSample("Test1", cutoff - DAY_MS);

  const report = getRetentionReport(db, NOW, 730);

  assert.equal(report.dryRun, true);
  assert.equal(report.eligibleSamples, 1);

  const result = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM telemetry_history
    `,
    )
    .get();

  assert.equal(result.count, 1);
});
