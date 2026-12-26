const { test } = require("node:test");
const assert = require("node:assert/strict");

const { openDatabase } = require("../src/database/database");

const { DeviceRepository } = require("../src/repositories/device.repository");

const {
  TelemetryRepository,
} = require("../src/repositories/telemetry.repository");

const START = 1800000000000;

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
    lastUpdate: START,
    ...overrides,
  };
}

function createRepositories(t) {
  const db = openDatabase(":memory:");

  t.after(() => db.close());

  const devices = new DeviceRepository(db);
  const telemetry = new TelemetryRepository(db);

  devices.upsert(createTelemetry());

  return {
    devices,
    telemetry,
  };
}

// =====================================================
// STORE TELEMETRY
// =====================================================

test("Telemetry repository stores a sample", (t) => {
  const { telemetry } = createRepositories(t);

  assert.equal(telemetry.record(createTelemetry()), true);

  const history = telemetry.findByDevice("Test1", START, START + 60000);

  assert.equal(history.length, 1);
  assert.equal(history[0].temp, 21.5);
  assert.equal(history[0].sensorValid, true);
});

// =====================================================
// SAMPLE INTERVAL
// =====================================================

test("Telemetry stores one sample per minute", (t) => {
  const { telemetry } = createRepositories(t);

  telemetry.record(createTelemetry());

  const duplicate = telemetry.record(
    createTelemetry({
      temp: 22,
      lastUpdate: START + 10000,
    }),
  );

  assert.equal(duplicate, false);

  const history = telemetry.findByDevice("Test1", START, START + 60000);

  assert.equal(history.length, 1);
  assert.equal(history[0].temp, 21.5);
});

// =====================================================
// NEXT MINUTE
// =====================================================

test("Telemetry accepts a sample in the next minute", (t) => {
  const { telemetry } = createRepositories(t);

  telemetry.record(createTelemetry());

  const inserted = telemetry.record(
    createTelemetry({
      lastUpdate: START + 60000,
    }),
  );

  assert.equal(inserted, true);

  const history = telemetry.findByDevice("Test1", START, START + 120000);

  assert.equal(history.length, 2);
});

// =====================================================
// MULTIPLE DEVICES
// =====================================================

test("Telemetry history is independent per device", (t) => {
  const { devices, telemetry } = createRepositories(t);

  const living = createTelemetry({
    id: "Living",
  });

  devices.upsert(living);

  telemetry.record(createTelemetry());
  telemetry.record(living);

  assert.equal(telemetry.findByDevice("Test1", START, START + 60000).length, 1);

  assert.equal(
    telemetry.findByDevice("Living", START, START + 60000).length,
    1,
  );
});

// =====================================================
// SENSOR FAULT
// =====================================================

test("Telemetry preserves failed and unknown sensor states", (t) => {
  const { telemetry } = createRepositories(t);

  telemetry.record(
    createTelemetry({
      temp: null,
      rawTemp: null,
      hum: null,
      sensorValid: false,
    }),
  );

  telemetry.record(
    createTelemetry({
      sensorValid: null,
      lastUpdate: START + 60000,
    }),
  );

  const history = telemetry.findByDevice("Test1", START, START + 120000);

  assert.equal(history[0].temp, null);
  assert.equal(history[0].sensorValid, false);

  assert.equal(history[1].sensorValid, null);
});

// =====================================================
// HISTORY QUERY
// =====================================================

test("Telemetry history supports time ranges and limits", (t) => {
  const { telemetry } = createRepositories(t);

  for (let i = 0; i < 3; i++) {
    telemetry.record(
      createTelemetry({
        lastUpdate: START + i * 60000,
      }),
    );
  }

  const history = telemetry.findByDevice(
    "Test1",
    START + 60000,
    START + 120000,
  );

  assert.equal(history.length, 1);
  assert.equal(history[0].sampledAt, START + 60000);

  const limited = telemetry.findByDevice("Test1", START, START + 180000, 2);

  assert.equal(limited.length, 2);
  assert.equal(limited[0].sampledAt, START);
});

// =====================================================
// INPUT VALIDATION
// =====================================================

test("Telemetry repository rejects invalid arguments", (t) => {
  const { telemetry } = createRepositories(t);

  assert.throws(
    () =>
      telemetry.record(
        createTelemetry({
          lastUpdate: -1,
        }),
      ),
    /Invalid telemetry timestamp/,
  );

  assert.throws(
    () => telemetry.findByDevice("Test1", START, START),
    /Invalid time range/,
  );

  assert.throws(
    () => telemetry.findByDevice("Test1", START, START + 60000, 0),
    /Invalid history limit/,
  );
});
