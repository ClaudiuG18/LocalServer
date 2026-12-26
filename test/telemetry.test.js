const { test } = require("node:test");
const assert = require("node:assert/strict");

const { validateTelemetry } = require("../src/validation/telemetry.validation");

function createTelemetry(overrides = {}) {
  return {
    id: "Living",
    temp: 24.2,
    rawTemp: 28,
    hum: 36,
    setpoint: 24,
    calibTemp: -3.8,
    hyst: 0.3,
    relay: 0,
    ...overrides,
  };
}

test("Accepts legacy firmware telemetry", () => {
  const result = validateTelemetry(createTelemetry());

  assert.equal(result.ok, true);
  assert.equal(result.value.hyst, 0.3);
  assert.equal(result.value.firmwareVersion, null);
  assert.equal(result.value.sensorValid, null);
  assert.equal(result.value.sensorStatus, "unknown");
});

test("Preserves firmware diagnostic information", () => {
  const result = validateTelemetry(
    createTelemetry({
      hyst: 0.5,
      firmwareVersion: "0.1.0-dev",
      gitCommit: "6c0b875",
      gitDirty: false,
      sensorStatus: "ok",
      sensorValid: true,
      settingsPersisted: true,
      storageStatus: "saved",
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.value.firmwareVersion, "0.1.0-dev");
  assert.equal(result.value.gitCommit, "6c0b875");
  assert.equal(result.value.gitDirty, false);
  assert.equal(result.value.sensorValid, true);
  assert.equal(result.value.settingsPersisted, true);
  assert.equal(result.value.storageStatus, "saved");
});

test("Accepts sensor fault telemetry", () => {
  const result = validateTelemetry(
    createTelemetry({
      temp: null,
      rawTemp: null,
      hum: null,
      relay: 0,
      sensorStatus: "unavailable",
      sensorValid: false,
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.value.temp, null);
  assert.equal(result.value.sensorValid, false);
  assert.equal(result.value.relay, 0);
});

test("Rejects missing device ID", () => {
  const result = validateTelemetry(
    createTelemetry({
      id: "",
    }),
  );

  assert.equal(result.ok, false);
});

test("Rejects invalid temperature without sensor fault", () => {
  const result = validateTelemetry(
    createTelemetry({
      temp: "invalid",
    }),
  );

  assert.equal(result.ok, false);
});

test("Rejects invalid thermostat settings", () => {
  const result = validateTelemetry(
    createTelemetry({
      setpoint: null,
    }),
  );

  assert.equal(result.ok, false);
});

test("Rejects invalid relay state", () => {
  const result = validateTelemetry(
    createTelemetry({
      relay: 5,
    }),
  );

  assert.equal(result.ok, false);
});

test("Preserves false diagnostic flags", () => {
  const result = validateTelemetry(
    createTelemetry({
      gitDirty: false,
      settingsPersisted: false,
    }),
  );

  assert.equal(result.ok, true);
  assert.equal(result.value.gitDirty, false);
  assert.equal(result.value.settingsPersisted, false);
});
