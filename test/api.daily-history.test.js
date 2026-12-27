const { test } = require("node:test");
const assert = require("node:assert/strict");

const { createApp } = require("../server");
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

const NOW = Date.UTC(2026, 11, 27);
const CUTOFF = calculateCutoff(NOW, 730);
const OLD_DAY = CUTOFF - DAY_MS;

// =====================================================
// HELPERS
// =====================================================

async function setup(t) {
  const db = openDatabase(":memory:");

  let server;

  t.after(async () => {
    try {
      if (server) {
        await new Promise((resolve, reject) => {
          server.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      }
    } finally {
      db.close();
    }
  });

  const devices = new DeviceRepository(db);
  const telemetry = new TelemetryRepository(db);

  function insertSample(timestamp, temp) {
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
    };

    devices.upsert(device);
    telemetry.record(device);
  }

  insertSample(OLD_DAY, 20);
  insertSample(OLD_DAY + 60000, 22);

  archiveExpiredTelemetry(db, { now: NOW });

  insertSample(NOW, 24);
  insertSample(NOW + 60000, 26);

  const app = createApp(db, {
    clock: () => NOW,
  });

  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", resolve);
    server.once("error", reject);
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function getDaily(overrides = {}) {
    const params = new URLSearchParams({
      deviceId: "Test1",
      from: OLD_DAY,
      to: NOW + DAY_MS,
      ...overrides,
    });

    const response = await fetch(`${baseUrl}/api/history/daily?${params}`);

    return {
      status: response.status,
      data: await response.json(),
    };
  }

  return { db, getDaily };
}

// =====================================================
// TC-API-DAILY-01
// =====================================================

test("Daily history API returns raw and archived statistics", async (t) => {
  const { getDaily } = await setup(t);

  const result = await getDaily();

  assert.equal(result.status, 200);
  assert.equal(result.data.ok, true);
  assert.equal(result.data.deviceId, "Test1");
  assert.equal(result.data.timezone, "UTC");
  assert.equal(result.data.count, 2);

  const [archived, recent] = result.data.days;

  assert.equal(archived.dayStart, OLD_DAY);
  assert.equal(archived.sampleCount, 2);
  assert.equal(archived.tempMin, 20);
  assert.equal(archived.tempMax, 22);
  assert.equal(archived.tempAvg, 21);

  assert.equal(recent.dayStart, NOW);
  assert.equal(recent.sampleCount, 2);
  assert.equal(recent.tempMin, 24);
  assert.equal(recent.tempMax, 26);
  assert.equal(recent.tempAvg, 25);
});

// =====================================================
// TC-API-DAILY-02
// =====================================================

test("Daily history API rejects unknown devices", async (t) => {
  const { getDaily } = await setup(t);

  const result = await getDaily({
    deviceId: "UnknownDevice",
  });

  assert.equal(result.status, 404);
  assert.equal(result.data.ok, false);
  assert.equal(result.data.error, "Device not found");
});

// =====================================================
// TC-API-DAILY-03
// =====================================================

test("Daily history API returns empty days for valid empty range", async (t) => {
  const { getDaily } = await setup(t);

  const result = await getDaily({
    from: NOW + DAY_MS,
    to: NOW + 2 * DAY_MS,
  });

  assert.equal(result.status, 200);
  assert.equal(result.data.ok, true);
  assert.equal(result.data.count, 0);
  assert.deepEqual(result.data.days, []);
});

// =====================================================
// TC-API-DAILY-04
// =====================================================

test("Daily history API rejects invalid device IDs", async (t) => {
  const { getDaily } = await setup(t);

  for (const deviceId of ["", " ", "x".repeat(65)]) {
    const result = await getDaily({ deviceId });

    assert.equal(result.status, 400);
    assert.equal(result.data.ok, false);
    assert.equal(result.data.error, "Invalid device ID");
  }
});

// =====================================================
// TC-API-DAILY-05
// =====================================================

test("Daily history API validates timestamps and UTC boundaries", async (t) => {
  const { getDaily } = await setup(t);

  for (const from of ["invalid", "-1", "", "1.5"]) {
    const result = await getDaily({ from });

    assert.equal(result.status, 400);
    assert.equal(result.data.ok, false);
  }

  const reversed = await getDaily({
    from: NOW + DAY_MS,
    to: NOW,
  });

  assert.equal(reversed.status, 400);

  const unaligned = await getDaily({
    from: NOW + 1000,
    to: NOW + DAY_MS,
  });

  assert.equal(unaligned.status, 400);

  assert.equal(unaligned.data.error, "Time range must use UTC day boundaries");
});

// =====================================================
// TC-API-DAILY-06
// =====================================================

test("Daily history API enforces maximum time range", async (t) => {
  const { getDaily } = await setup(t);

  const accepted = await getDaily({
    from: NOW - 3660 * DAY_MS,
    to: NOW,
  });

  assert.equal(accepted.status, 200);

  const rejected = await getDaily({
    from: NOW - 3661 * DAY_MS,
    to: NOW,
  });

  assert.equal(rejected.status, 400);

  assert.equal(rejected.data.error, "Time range exceeds 3660 days");
});

// =====================================================
// TC-API-DAILY-07
// =====================================================

test("Daily history API returns 503 when database query fails", async (t) => {
  const { db, getDaily } = await setup(t);

  // Simulate missing storage in isolated test database.

  db.exec("DROP TABLE telemetry_daily");

  const result = await getDaily();

  assert.equal(result.status, 503);
  assert.equal(result.data.ok, false);

  assert.equal(result.data.error, "Daily history unavailable");
});
