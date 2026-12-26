const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  validateControlCommand,
} = require("../src/validation/thermostat.validation");

test("Accepts minimum parameter values", () => {
  const result = validateControlCommand({
    setpoint: 5,
    calibTemp: -20,
  });

  assert.equal(result.ok, true);
});

test("Accepts maximum parameter values", () => {
  const result = validateControlCommand({
    setpoint: 30,
    calibTemp: 20,
  });

  assert.equal(result.ok, true);
});

test("Rejects parameter values outside allowed limits", () => {
  for (const command of [
    { setpoint: 4.9 },
    { setpoint: 30.1 },
    { calibTemp: -20.1 },
    { calibTemp: 20.1 },
  ]) {
    assert.equal(validateControlCommand(command).ok, false);
  }
});

test("Rejects invalid numeric types", () => {
  for (const value of [
    null,
    true,
    false,
    "",
    "abc",
    " ",
    NaN,
    Infinity,
    [],
    {},
  ]) {
    assert.equal(
      validateControlCommand({
        setpoint: value,
      }).ok,
      false,
    );
  }
});

test("Accepts partial settings update", () => {
  const result = validateControlCommand({
    setpoint: 24,
  });

  assert.deepEqual(result, {
    ok: true,
    value: {
      setpoint: 24,
    },
  });
});

test("Rejects entire command if one parameter is invalid", () => {
  const result = validateControlCommand({
    setpoint: 25,
    calibTemp: 21,
  });

  assert.equal(result.ok, false);
  assert.equal(result.value, undefined);
});

test("Converts compatible numeric strings", () => {
  const result = validateControlCommand({
    setpoint: "23.5",
    calibTemp: "-3.8",
  });

  assert.deepEqual(result, {
    ok: true,
    value: {
      setpoint: 23.5,
      calibTemp: -3.8,
    },
  });
});

test("Rejects commands without supported parameters", () => {
  for (const command of [{}, null, [], { hyst: 0.3 }]) {
    assert.equal(validateControlCommand(command).ok, false);
  }
});
