const { test } = require("node:test");
const assert = require("node:assert/strict");

const { createApp } = require("../server");
const { openDatabase } = require("../src/database/database");
const { DEVICE_OFFLINE_TIMEOUT_MS } = require("../src/services/device.service");
const { COMMAND_TTL_MS } = require("../src/services/command.service");

async function setup(t) {
  let now = 1800000000000;
  const db = openDatabase(":memory:");
  let server;

  t.after(async () => {
    try {
      if (server) {
        await new Promise((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        });
      }
    } finally {
      db.close();
    }
  });

  const app = createApp(db, { clock: () => now });
  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", resolve);
    server.once("error", reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function post(path, body) {
    const response = await fetch(baseUrl + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }

  const device = {
    id: "Test1", temp: 21, rawTemp: 21, hum: 60,
    setpoint: 22, calibTemp: 0, hyst: 0.5, relay: 0,
  };

  return {
    post,
    device,
    advance(ms) { now += ms; },
  };
}

test("API rejects commands for unknown devices", async (t) => {
  const { post, device } = await setup(t);
  const result = await post("/api/server", { id: device.id, cmd: { setpoint: 24 } });
  assert.equal(result.status, 404);
  assert.equal(result.data.error, "Device not found");
  const esp = await post("/api/esp", device);
  assert.deepEqual(esp.data.cmd, { setpoint: 22, calibTemp: 0 });
});

test("API rejects commands for offline legacy devices", async (t) => {
  const { post, device, advance } = await setup(t);
  await post("/api/esp", device);
  advance(DEVICE_OFFLINE_TIMEOUT_MS);
  const result = await post("/api/server", { id: device.id, cmd: { setpoint: 24 } });
  assert.equal(result.status, 409);
  assert.equal(result.data.error, "Device offline");
  const esp = await post("/api/esp", device);
  assert.deepEqual(esp.data.cmd, { setpoint: 22, calibTemp: 0 });
});

test("API drops legacy command when local settings change", async (t) => {
  const { post, device } = await setup(t);
  await post("/api/esp", device);
  const queued = await post("/api/server", { id: device.id, cmd: { setpoint: 24 } });
  assert.equal(queued.status, 200);
  assert.deepEqual(queued.data.cmd, { setpoint: 24 });
  const esp = await post("/api/esp", { ...device, setpoint: 20 });
  assert.deepEqual(esp.data.cmd, { setpoint: 20, calibTemp: 0 });
  const poll = await post("/api/server", { id: device.id });
  assert.deepEqual(poll.data.cmd, {});
});

test("API does not deliver queued legacy commands after reconnect", async (t) => {
  const { post, device, advance } = await setup(t);
  await post("/api/esp", device);
  const queued = await post("/api/server", { id: device.id, cmd: { setpoint: 24 } });
  assert.equal(queued.status, 200);
  advance(DEVICE_OFFLINE_TIMEOUT_MS);
  const esp = await post("/api/esp", device);
  assert.deepEqual(esp.data.cmd, { setpoint: 22, calibTemp: 0 });
});

test("API no longer advertises expired legacy commands", async (t) => {
  const { post, device, advance } = await setup(t);
  await post("/api/esp", device);
  const queued = await post("/api/server", { id: device.id, cmd: { setpoint: 24 } });
  assert.equal(queued.status, 200);
  advance(COMMAND_TTL_MS);
  const poll = await post("/api/server", { id: device.id });
  assert.deepEqual(poll.data.cmd, {});
  const esp = await post("/api/esp", device);
  assert.deepEqual(esp.data.cmd, { setpoint: 22, calibTemp: 0 });
});
