const { test } = require("node:test");
const assert = require("node:assert/strict");

const { LegacyCommandManager } = require("../src/services/legacy-command.service");
const { COMMAND_TTL_MS } = require("../src/services/command.service");
const { DEVICE_OFFLINE_TIMEOUT_MS } = require("../src/services/device.service");

function fixture() {
  let now = 100000;
  const manager = new LegacyCommandManager({ clock: () => now });
  const device = { id: "Test1", setpoint: 22, calibTemp: 0, lastUpdate: now };

  return {
    manager,
    device,
    advance(ms) { now += ms; },
  };
}

test("Legacy command is delivered only once", () => {
  const { manager, device, advance } = fixture();
  manager.queue(device, { setpoint: 24 });
  advance(1000);
  assert.deepEqual(manager.getValues(device.id), { setpoint: 24 });
  assert.deepEqual(manager.take(device, device), { setpoint: 24 });
  assert.deepEqual(manager.take(device, device), {});
});

test("Legacy command expires exactly at TTL boundary", () => {
  const { manager, device, advance } = fixture();
  manager.queue(device, { setpoint: 24 });
  advance(COMMAND_TTL_MS - 1);
  assert.deepEqual(manager.getValues(device.id), { setpoint: 24 });
  advance(1);
  assert.deepEqual(manager.getValues(device.id), {});
  assert.deepEqual(manager.take(device, device), {});
});

test("Legacy partial updates merge without extending original TTL", () => {
  const { manager, device, advance } = fixture();
  manager.queue(device, { setpoint: 24 });
  advance(1000);
  manager.queue(device, { calibTemp: -2 });
  assert.deepEqual(manager.getValues(device.id), { setpoint: 24, calibTemp: -2 });
  advance(COMMAND_TTL_MS - 1000);
  assert.deepEqual(manager.getValues(device.id), {});
});

test("Legacy command is cancelled after local settings change", () => {
  const { manager, device } = fixture();
  for (const change of [{ setpoint: 20 }, { calibTemp: 1 }]) {
    manager.queue(device, { setpoint: 24 });
    assert.deepEqual(manager.take({ ...device, ...change }, device), {});
    assert.deepEqual(manager.getValues(device.id), {});
  }
});

test("Legacy command is cancelled after an offline gap", () => {
  const { manager, device, advance } = fixture();
  manager.queue(device, { setpoint: 24 });
  advance(DEVICE_OFFLINE_TIMEOUT_MS);
  assert.deepEqual(manager.take(device, device), {});
  assert.deepEqual(manager.getValues(device.id), {});
});

test("Legacy commands are isolated per device and can be cleared", () => {
  const { manager, device } = fixture();
  const other = { ...device, id: "Living" };
  manager.queue(device, { setpoint: 24 });
  manager.queue(other, { setpoint: 25 });
  manager.clear(device.id);
  assert.deepEqual(manager.getValues(device.id), {});
  assert.deepEqual(manager.take(other, other), { setpoint: 25 });
});
