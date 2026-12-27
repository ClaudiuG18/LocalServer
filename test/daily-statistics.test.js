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
} = require("../src/services/telemetry-archive.service");

const {
  getCombinedDailyStatistics,
} = require("../src/services/daily-statistics.service");

const NOW = Date.UTC(2026, 11, 27);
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

  return { db, insertSample };
}

// =====================================================
// TC-DAILY-01 - RAW TELEMETRY
// =====================================================

test("Daily statistics aggregate raw telemetry", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(NOW, 20, { hum: 40 });
  insertSample(NOW + 60000, 22, { hum: 60 });
  insertSample(NOW + 120000, 24, { hum: 80 });

  const [day] = getCombinedDailyStatistics(db, "Test1", NOW, NOW + DAY_MS);

  assert.equal(day.dayStart, NOW);
  assert.equal(day.sampleCount, 3);

  assert.equal(day.tempCount, 3);
  assert.equal(day.tempMin, 20);
  assert.equal(day.tempMax, 24);
  assert.equal(day.tempAvg, 22);

  assert.equal(day.humidityCount, 3);
  assert.equal(day.humidityMin, 40);
  assert.equal(day.humidityMax, 80);
  assert.equal(day.humidityAvg, 60);
});

// =====================================================
// TC-DAILY-02 - ARCHIVED AND RAW DATA
// =====================================================

test("Daily statistics combine archived and raw days", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(OLD_DAY, 20);
  insertSample(OLD_DAY + 60000, 22);

  insertSample(CUTOFF, 25);
  insertSample(CUTOFF + 60000, 27);

  archiveExpiredTelemetry(db, { now: NOW });

  const days = getCombinedDailyStatistics(
    db,
    "Test1",
    OLD_DAY,
    CUTOFF + DAY_MS,
  );

  assert.equal(days.length, 2);

  assert.equal(days[0].dayStart, OLD_DAY);
  assert.equal(days[0].sampleCount, 2);
  assert.equal(days[0].tempAvg, 21);

  assert.equal(days[1].dayStart, CUTOFF);
  assert.equal(days[1].sampleCount, 2);
  assert.equal(days[1].tempAvg, 26);
});

// =====================================================
// TC-DAILY-03 - WEIGHTED AVERAGE
// =====================================================

test("Daily statistics merge same-day data with weighted averages", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(OLD_DAY, 20);
  insertSample(OLD_DAY + 60000, 20);

  archiveExpiredTelemetry(db, { now: NOW });

  insertSample(OLD_DAY + 120000, 26);

  const [day] = getCombinedDailyStatistics(db, "Test1", OLD_DAY, CUTOFF);

  assert.equal(day.sampleCount, 3);
  assert.equal(day.tempCount, 3);
  assert.equal(day.tempMin, 20);
  assert.equal(day.tempMax, 26);
  assert.equal(day.tempAvg, 22);
});

// =====================================================
// TC-DAILY-04 - SENSOR VALIDATION
// =====================================================

test("Daily statistics exclude faulty sensors and accept legacy telemetry", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(NOW, 20, {
    hum: 40,
  });

  insertSample(NOW + 60000, 90, {
    hum: 100,
    sensorValid: false,
  });

  insertSample(NOW + 120000, 24, {
    hum: 60,
    sensorValid: null,
  });

  const [day] = getCombinedDailyStatistics(db, "Test1", NOW, NOW + DAY_MS);

  assert.equal(day.sampleCount, 3);
  assert.equal(day.tempCount, 2);
  assert.equal(day.tempMin, 20);
  assert.equal(day.tempMax, 24);
  assert.equal(day.tempAvg, 22);

  assert.equal(day.humidityCount, 2);
  assert.equal(day.humidityAvg, 50);
});

// =====================================================
// TC-DAILY-05 - INVALID MEASUREMENTS
// =====================================================

test("Daily statistics return null without valid measurements", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(NOW, null, {
    hum: null,
    sensorValid: false,
  });

  const [day] = getCombinedDailyStatistics(db, "Test1", NOW, NOW + DAY_MS);

  assert.equal(day.sampleCount, 1);

  assert.equal(day.tempCount, 0);
  assert.equal(day.tempMin, null);
  assert.equal(day.tempMax, null);
  assert.equal(day.tempAvg, null);

  assert.equal(day.humidityCount, 0);
  assert.equal(day.humidityMin, null);
  assert.equal(day.humidityMax, null);
  assert.equal(day.humidityAvg, null);
});

// =====================================================
// TC-DAILY-06 - DEVICE AND TIME ISOLATION
// =====================================================

test("Daily statistics respect device and UTC time boundaries", (t) => {
  const { db, insertSample } = setup(t);

  insertSample(NOW - 60000, 15);
  insertSample(NOW, 20);

  insertSample(NOW + 60000, 30, {
    id: "Living",
  });

  insertSample(NOW + DAY_MS, 25);

  const days = getCombinedDailyStatistics(db, "Test1", NOW, NOW + DAY_MS);

  assert.equal(days.length, 1);
  assert.equal(days[0].sampleCount, 1);
  assert.equal(days[0].tempAvg, 20);

  const missing = getCombinedDailyStatistics(
    db,
    "UnknownDevice",
    NOW,
    NOW + DAY_MS,
  );

  assert.deepEqual(missing, []);
});

// =====================================================
// TC-DAILY-07 - INPUT VALIDATION
// =====================================================

test("Daily statistics reject invalid arguments", (t) => {
  const { db } = setup(t);

  assert.throws(
    () => getCombinedDailyStatistics(db, "", NOW, NOW + DAY_MS),
    /Invalid device ID/,
  );

  assert.throws(
    () => getCombinedDailyStatistics(db, "Test1", NOW, NOW),
    /Invalid daily time range/,
  );

  assert.throws(
    () => getCombinedDailyStatistics(db, "Test1", NOW + 1000, NOW + DAY_MS),
    /Invalid daily time range/,
  );

  assert.throws(
    () => getCombinedDailyStatistics(db, "Test1", -DAY_MS, NOW),
    /Invalid daily time range/,
  );
});
