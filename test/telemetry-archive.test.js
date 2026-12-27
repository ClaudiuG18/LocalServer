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
} = require("../src/services/retention.service");

const {
  archiveExpiredTelemetry,
  getDailyStatistics,
} = require("../src/services/telemetry-archive.service");

const NOW = Date.UTC(2026, 11, 26);

const CUTOFF = calculateCutoff(NOW, 730);
const OLD_DAY = CUTOFF - DAY_MS;

// =====================================================
// HELPERS
// =====================================================

function setup(t) {
  const db = openDatabase(":memory:");

  t.after(() => db.close());

  const devices = new DeviceRepository(db);
  const telemetry = new TelemetryRepository(db);

  function insertSample(timestamp, temp, overrides = {}) {
    const device = {
      id: "Test1",
      temp,
      rawTemp: temp,
      hum: 60,
      setpoint: 22,
      calibTemp: 0,
      hyst: 0.5,
      relay: 0,
      sensorValid: true,
      lastUpdate: timestamp,
      ...overrides,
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
// DAILY AGGREGATION
// =====================================================

test("Archive calculates daily statistics and preserves recent samples", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(OLD_DAY, 20, { hum: 50 });

  insertSample(OLD_DAY + 60000, 22, { hum: 70 });

  insertSample(OLD_DAY + 120000, 90, {
    hum: 100,
    sensorValid: false,
  });

  // This sample is still inside retention period.

  insertSample(CUTOFF, 25);

  const result = archiveExpiredTelemetry(db, { now: NOW });

  assert.equal(result.archivedSamples, 3);

  const [day] = getDailyStatistics(db, "Test1", OLD_DAY, CUTOFF);

  assert.equal(day.sampleCount, 3);
  assert.equal(day.tempCount, 2);

  assert.equal(day.tempMin, 20);
  assert.equal(day.tempMax, 22);
  assert.equal(day.tempAvg, 21);

  assert.equal(day.humidityMin, 50);
  assert.equal(day.humidityMax, 70);
  assert.equal(day.humidityAvg, 60);

  const remaining = db
    .prepare(
      `
      SELECT temp FROM telemetry_history
    `,
    )
    .all();

  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].temp, 25);
});

// =====================================================
// REPEATED ARCHIVE
// =====================================================

test("Repeated archiving does not duplicate statistics", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(OLD_DAY, 21);

  archiveExpiredTelemetry(db, { now: NOW });

  const repeated = archiveExpiredTelemetry(db, { now: NOW });

  assert.equal(repeated.archivedSamples, 0);

  const [day] = getDailyStatistics(db, "Test1", OLD_DAY, CUTOFF);

  assert.equal(day.sampleCount, 1);
});

// =====================================================
// MERGE ADDITIONAL SAMPLES
// =====================================================

test("Archive merges additional samples using weighted statistics", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(OLD_DAY, 20);
  insertSample(OLD_DAY + 60000, 20);

  archiveExpiredTelemetry(db, { now: NOW });

  insertSample(OLD_DAY + 120000, 26);

  archiveExpiredTelemetry(db, { now: NOW });

  const [day] = getDailyStatistics(db, "Test1", OLD_DAY, CUTOFF);

  assert.equal(day.tempCount, 3);
  assert.equal(day.tempAvg, 22);
  assert.equal(day.tempMin, 20);
  assert.equal(day.tempMax, 26);
});

// =====================================================
// DEVICE ISOLATION
// =====================================================

test("Daily statistics are independent per device", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(OLD_DAY, 21, {
    id: "Living",
  });

  insertSample(OLD_DAY, 19, {
    id: "Coridor",
  });

  archiveExpiredTelemetry(db, { now: NOW });

  const [living] = getDailyStatistics(db, "Living", OLD_DAY, CUTOFF);

  const [coridor] = getDailyStatistics(db, "Coridor", OLD_DAY, CUTOFF);

  assert.equal(living.tempAvg, 21);
  assert.equal(coridor.tempAvg, 19);
});

// =====================================================
// SENSOR FAULT DATA
// =====================================================

test("Invalid measurements produce null daily statistics", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(OLD_DAY, null, {
    hum: null,
    sensorValid: false,
  });

  archiveExpiredTelemetry(db, { now: NOW });

  const [day] = getDailyStatistics(db, "Test1", OLD_DAY, CUTOFF);

  assert.equal(day.sampleCount, 1);

  assert.equal(day.tempCount, 0);
  assert.equal(day.tempAvg, null);
  assert.equal(day.tempMin, null);
  assert.equal(day.tempMax, null);

  assert.equal(day.humidityCount, 0);
  assert.equal(day.humidityAvg, null);
});

// =====================================================
// ARCHIVE TRANSACTION ROLLBACK
// =====================================================

test("Failed archive deletion rolls back statistics", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(OLD_DAY, 21);

  db.exec(`
      CREATE TRIGGER simulate_archive_failure
      BEFORE DELETE ON telemetry_history
      BEGIN
        SELECT RAISE(
          ABORT,
          'Simulated archive failure'
        );
      END;
    `);

  assert.throws(
    () => archiveExpiredTelemetry(db, { now: NOW }),
    /Simulated archive failure/,
  );

  const raw = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM telemetry_history
    `,
    )
    .get();

  const daily = db
    .prepare(
      `
      SELECT COUNT(*) AS count
      FROM telemetry_daily
    `,
    )
    .get();

  assert.equal(raw.count, 1);
  assert.equal(daily.count, 0);
});
