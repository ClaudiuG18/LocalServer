const { test } = require("node:test");
const assert = require("node:assert/strict");

const { createApp } = require("../server");

const { openDatabase } = require("../src/database/database");

const { DeviceRepository } = require("../src/repositories/device.repository");

const {
  TelemetryRepository,
} = require("../src/repositories/telemetry.repository");

const START = 1800000000000;

// =====================================================
// HELPERS
// =====================================================

function createTelemetry(overrides = {}) {
  return {
    id: "Test1",
    temp: 21.5,
    rawTemp: 26.5,
    hum: 60,
    setpoint: 22,
    calibTemp: -5,
    hyst: 0.5,
    relay: 0,
    sensorValid: true,
    protocolVersion: 2,
    bootId: "test-boot-id",
    settingsRevision: 0,
    ...overrides,
  };
}

async function setup(t) {
  const db = openDatabase(":memory:");

  const devices = new DeviceRepository(db);
  const telemetry = new TelemetryRepository(db);

  let now = START;
  let server;

  t.after(async () => {
    try {
      if (server?.listening) {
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

  const app = createApp(db, {
    clock: () => now,
  });

  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", resolve);
    server.once("error", reject);
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function post(path, body) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    return {
      status: response.status,
      data: await response.json(),
    };
  }
  async function get(path) {
    const response = await fetch(`${baseUrl}${path}`);

    return {
      status: response.status,
      data: await response.json(),
    };
  }
  return {
    db,
    devices,
    telemetry,
    post,
    get,
    advanceTime: (milliseconds) => {
      now += milliseconds;
    },
  };
}

// =====================================================
// CURRENT STATE AND HISTORY
// =====================================================

test("API updates current telemetry and samples history", async (t) => {
  const { devices, telemetry, post, advanceTime } = await setup(t);

  const first = await post("/api/esp", createTelemetry());

  assert.equal(first.status, 200);

  advanceTime(10000);

  const second = await post(
    "/api/esp",
    createTelemetry({
      temp: 22,
      rawTemp: 27,
    }),
  );

  assert.equal(second.status, 200);

  // Current state is updated immediately.

  assert.equal(devices.findById("Test1").temp, 22);

  // History retains the first sample.

  let history = telemetry.findByDevice("Test1", START, START + 120000);

  assert.equal(history.length, 1);
  assert.equal(history[0].temp, 21.5);

  // Move to the next minute.

  advanceTime(50000);

  const third = await post(
    "/api/esp",
    createTelemetry({
      temp: 22.5,
      rawTemp: 27.5,
    }),
  );

  assert.equal(third.status, 200);

  history = telemetry.findByDevice("Test1", START, START + 120000);

  assert.equal(history.length, 2);
  assert.equal(history[1].temp, 22.5);
});

// =====================================================
// INVALID TELEMETRY
// =====================================================

test("Invalid telemetry does not modify the database", async (t) => {
  const { devices, telemetry, post } = await setup(t);

  const result = await post(
    "/api/esp",
    createTelemetry({
      relay: 2,
    }),
  );

  assert.equal(result.status, 400);

  assert.equal(devices.count(), 0);

  const history = telemetry.findByDevice("Test1", START, START + 60000);

  assert.equal(history.length, 0);
});

// =====================================================
// TRANSACTION ROLLBACK - EXISTING DEVICE
// =====================================================

test("History failure rolls back current device update", async (t) => {
  const { db, devices, telemetry, post, advanceTime } = await setup(t);

  const first = await post("/api/esp", createTelemetry());

  assert.equal(first.status, 200);

  advanceTime(60000);

  // Simulate a database write failure.

  db.exec(`
      CREATE TRIGGER simulate_history_failure
      BEFORE INSERT ON telemetry_history
      BEGIN
        SELECT RAISE(
          ABORT,
          'Simulated telemetry failure'
        );
      END;
    `);

  const failed = await post(
    "/api/esp",
    createTelemetry({
      temp: 28,
      rawTemp: 33,
    }),
  );

  assert.equal(failed.status, 503);

  // Current device state must remain unchanged.

  assert.equal(devices.findById("Test1").temp, 21.5);

  assert.equal(devices.findById("Test1").lastUpdate, START);

  const history = telemetry.findByDevice("Test1", START, START + 120000);

  assert.equal(history.length, 1);
  assert.equal(history[0].temp, 21.5);

  // Remove failure and verify recovery.

  db.exec(`
      DROP TRIGGER simulate_history_failure;
    `);

  const recovered = await post(
    "/api/esp",
    createTelemetry({
      temp: 28,
      rawTemp: 33,
    }),
  );

  assert.equal(recovered.status, 200);

  assert.equal(devices.findById("Test1").temp, 28);

  assert.equal(
    telemetry.findByDevice("Test1", START, START + 120000).length,
    2,
  );
});

// =====================================================
// TRANSACTION ROLLBACK - NEW DEVICE
// =====================================================

test("History failure prevents partial device registration", async (t) => {
  const { db, devices, telemetry, post } = await setup(t);

  db.exec(`
      CREATE TRIGGER simulate_history_failure
      BEFORE INSERT ON telemetry_history
      BEGIN
        SELECT RAISE(
          ABORT,
          'Simulated telemetry failure'
        );
      END;
    `);

  const result = await post("/api/esp", createTelemetry());

  assert.equal(result.status, 503);

  assert.equal(devices.count(), 0);

  assert.equal(devices.findById("Test1"), null);

  assert.equal(telemetry.findByDevice("Test1", START, START + 60000).length, 0);

  const status = await post("/api/server", {});

  assert.deepEqual(status.data.rooms, []);
});

// =====================================================
// HISTORY API HELPERS
// =====================================================

function historyPath(
  deviceId,
  from = START,
  to = START + 180000,
  limit = 1440,
) {
  const params = new URLSearchParams({
    deviceId,
    from,
    to,
    limit,
  });

  return `/api/history?${params}`;
}

// =====================================================
// REQUIRED PARAMETERS
// =====================================================

test("History API rejects missing parameters", async (t) => {
  const { get } = await setup(t);

  const missingDevice = await get("/api/history");

  assert.equal(missingDevice.status, 400);

  const missingRange = await get("/api/history?deviceId=Test1");

  assert.equal(missingRange.status, 400);
});

// =====================================================
// INVALID TIME RANGE
// =====================================================

test("History API rejects invalid timestamps", async (t) => {
  const { get } = await setup(t);

  const invalid = await get(historyPath("Test1", "invalid", START + 60000));

  assert.equal(invalid.status, 400);

  const reversed = await get(historyPath("Test1", START + 60000, START));

  assert.equal(reversed.status, 400);

  const duplicate = await get(historyPath("Test1") + `&from=${START}`);

  assert.equal(duplicate.status, 400);
});

// =====================================================
// QUERY LIMITS
// =====================================================

test("History API enforces range and result limits", async (t) => {
  const { get } = await setup(t);

  const excessiveRange = await get(
    historyPath("Test1", START, START + 32 * 86400000),
  );

  assert.equal(excessiveRange.status, 400);

  const excessiveLimit = await get(
    historyPath("Test1", START, START + 60000, 5001),
  );

  assert.equal(excessiveLimit.status, 400);

  const zeroLimit = await get(historyPath("Test1", START, START + 60000, 0));

  assert.equal(zeroLimit.status, 400);
});

// =====================================================
// UNKNOWN DEVICE
// =====================================================

test("History API returns 404 for an unknown device", async (t) => {
  const { get } = await setup(t);

  const result = await get(historyPath("UnknownDevice"));

  assert.equal(result.status, 404);
  assert.equal(result.data.ok, false);
});

// =====================================================
// DEVICE ISOLATION AND TIME RANGE
// =====================================================

test("History API isolates devices and filters time ranges", async (t) => {
  const { post, get, advanceTime } = await setup(t);

  await post(
    "/api/esp",
    createTelemetry({
      id: "Living",
      temp: 21,
    }),
  );

  await post(
    "/api/esp",
    createTelemetry({
      id: "Coridor",
      temp: 19,
    }),
  );

  advanceTime(60000);

  await post(
    "/api/esp",
    createTelemetry({
      id: "Living",
      temp: 22,
    }),
  );

  const result = await get(historyPath("Living", START, START + 60000));

  assert.equal(result.status, 200);
  assert.equal(result.data.count, 1);

  assert.equal(result.data.samples[0].deviceId, "Living");

  assert.equal(result.data.samples[0].temp, 21);

  assert.equal(result.data.hasMore, false);
  assert.equal(result.data.nextFrom, null);
});

// =====================================================
// PAGINATION
// =====================================================

test("History API supports pagination without duplicates", async (t) => {
  const { post, get, advanceTime } = await setup(t);

  for (let i = 0; i < 3; i++) {
    await post(
      "/api/esp",
      createTelemetry({
        temp: 21 + i,
      }),
    );

    advanceTime(60000);
  }

  const first = await get(historyPath("Test1", START, START + 180000, 2));

  assert.equal(first.status, 200);
  assert.equal(first.data.count, 2);
  assert.equal(first.data.hasMore, true);

  assert.equal(first.data.nextFrom, START + 60001);

  const second = await get(
    historyPath("Test1", first.data.nextFrom, START + 180000, 2),
  );

  assert.equal(second.status, 200);
  assert.equal(second.data.count, 1);
  assert.equal(second.data.hasMore, false);
  assert.equal(second.data.nextFrom, null);

  const temperatures = [...first.data.samples, ...second.data.samples].map(
    (sample) => sample.temp,
  );

  assert.deepEqual(temperatures, [21, 22, 23]);
});

// =====================================================
// EMPTY HISTORY
// =====================================================

test("History API returns an empty result for a known device", async (t) => {
  const { post, get } = await setup(t);

  await post("/api/esp", createTelemetry());

  const result = await get(historyPath("Test1", START + 60000, START + 120000));

  assert.equal(result.status, 200);
  assert.equal(result.data.count, 0);
  assert.deepEqual(result.data.samples, []);
  assert.equal(result.data.hasMore, false);
  assert.equal(result.data.nextFrom, null);
});
