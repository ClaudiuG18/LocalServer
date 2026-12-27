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

test("Telemetry accepts minimum and maximum thermostat settings", () => {
  for (const settings of [
    { setpoint: 5, calibTemp: -20 },
    { setpoint: 30, calibTemp: 20 },
  ]) {
    const result = validateTelemetry(createTelemetry(settings));
    assert.equal(result.ok, true);
    assert.equal(result.value.setpoint, settings.setpoint);
    assert.equal(result.value.calibTemp, settings.calibTemp);
  }
});

test("Telemetry rejects out-of-range setpoint and calibration", () => {
  for (const [field, values] of [
    ["setpoint", [4.99, 30.01]],
    ["calibTemp", [-20.01, 20.01]],
  ]) {
    for (const value of values) {
      const result = validateTelemetry(createTelemetry({ [field]: value }));
      assert.equal(result.ok, false);
      assert.equal(result.error, `Invalid telemetry field: ${field}`);
    }
  }
});

test("Legacy telemetry accepts both supported hysteresis values and float rounding", () => {
  for (const hyst of [0.3, 0.30000001, 0.5, "0.5"]) {
    assert.equal(validateTelemetry(createTelemetry({ hyst })).ok, true);
  }
  for (const hyst of [0, -0.5, 0.4, 1, 100]) {
    const result = validateTelemetry(createTelemetry({ hyst }));
    assert.equal(result.ok, false);
    assert.equal(result.error, "Invalid telemetry field: hyst");
  }
});

test("Protocol v2 telemetry requires current hysteresis", () => {
  const protocol = { protocolVersion: 2, bootId: "boot-1", settingsRevision: 0 };
  assert.equal(validateTelemetry(createTelemetry({ ...protocol, hyst: 0.5 })).ok, true);
  for (const hyst of [0.3, 0.4, 0.6]) {
    const result = validateTelemetry(createTelemetry({ ...protocol, hyst }));
    assert.equal(result.ok, false);
    assert.equal(result.error, "Invalid telemetry field: hyst");
  }
});
