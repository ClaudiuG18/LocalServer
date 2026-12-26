const { test } = require("node:test");
const assert = require("node:assert/strict");

const { withDeviceStatus } = require("../src/services/device.service");

test("Recently updated device is online", () => {
  const device = {
    id: "Living",
    lastUpdate: 1000,
  };

  const result = withDeviceStatus(device, 6000);

  assert.equal(result.online, true);
  assert.equal(result.ageMs, 5000);
});

test("Device becomes offline at timeout boundary", () => {
  const device = {
    id: "Living",
    lastUpdate: 1000,
  };

  const result = withDeviceStatus(device, 31000);

  assert.equal(result.online, false);
  assert.equal(result.ageMs, 30000);
});

test("Device status calculation preserves original data", () => {
  const device = {
    id: "Living",
    temp: 24,
    lastUpdate: 1000,
  };

  const result = withDeviceStatus(device, 2000);

  assert.equal(result.id, "Living");
  assert.equal(result.temp, 24);

  assert.equal(device.online, undefined);
  assert.equal(device.ageMs, undefined);
});
