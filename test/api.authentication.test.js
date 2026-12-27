const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../server");
const { openDatabase } = require("../src/database/database");
const { createApiAuth } = require("../src/security/api-auth");

// Synthetic credentials used exclusively by this isolated test server.
const OPERATOR = "operator-test-".padEnd(64, "a");
const LIVING = "living-test-".padEnd(64, "b");
const CORIDOR = "coridor-test-".padEnd(64, "c");

async function setup(t) {
  const db = openDatabase(":memory:");
  let server;
  t.after(async () => {
    try {
      if (server?.listening) await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    } finally { db.close(); }
  });

  const auth = createApiAuth({
    API_AUTH_MODE: "required",
    API_OPERATOR_TOKEN: OPERATOR,
    API_DEVICE_TOKENS: JSON.stringify({ Living: LIVING, Coridor: CORIDOR }),
  });
  const app = createApp(db, { auth });
  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(path, { body, token, authorization } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token !== undefined) headers.Authorization = "Bearer " + token;
    if (authorization !== undefined) headers.Authorization = authorization;
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }

  function telemetry(overrides = {}) {
    return {
      id: "Living", temp: 21, rawTemp: 21, hum: 60,
      setpoint: 22, calibTemp: 0, hyst: 0.5, relay: 0,
      ...overrides,
    };
  }
  return { request, telemetry, db };
}

test("API status remains public while operational routes require authentication", async (t) => {
  const { request } = await setup(t);
  assert.equal((await request("/api")).status, 200);
  for (const path of [
    "/api/history?deviceId=Living&from=0&to=60000",
    "/api/history/daily?deviceId=Living&from=0&to=86400000",
    "/api/commands?deviceId=Living",
    "/api/commands/00000000-0000-4000-8000-000000000000",
    "/API/HISTORY",
  ]) {
    assert.equal((await request(path)).status, 401);
  }
  assert.equal((await request("/api/server", { body: {} })).status, 401);
});

test("Unauthenticated or malformed device tokens cannot write telemetry", async (t) => {
  const { request, telemetry, db } = await setup(t);
  for (const credentials of [{}, { token: "wrong" }, { authorization: "Basic " + LIVING }, { authorization: "Bearer " + LIVING + " extra" }]) {
    const result = await request("/api/esp", { body: telemetry(), ...credentials });
    assert.equal(result.status, 401);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM devices").get().count, 0);
});

test("Device credentials are bound to their own device ID", async (t) => {
  const { request, telemetry, db } = await setup(t);
  for (const id of ["Coridor", "UnknownDevice"]) {
    assert.equal((await request("/api/esp", { body: telemetry({ id }), token: LIVING })).status, 401);
  }
  assert.equal((await request("/api/esp", { body: telemetry(), token: OPERATOR })).status, 401);
  assert.equal((await request("/api/esp", { body: telemetry(), token: CORIDOR })).status, 401);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM devices").get().count, 0);
  assert.equal((await request("/api/esp", { body: telemetry(), token: LIVING })).status, 200);
});

test("Device token cannot access operator endpoints or queue commands", async (t) => {
  const { request, telemetry } = await setup(t);
  await request("/api/esp", { body: telemetry(), token: LIVING });
  const command = await request("/api/server", {
    token: LIVING, body: { id: "Living", cmd: { setpoint: 25 } },
  });
  assert.equal(command.status, 401);
  assert.equal((await request("/api/history?deviceId=Living&from=0&to=60000", { token: LIVING })).status, 401);
  const next = await request("/api/esp", { body: telemetry(), token: LIVING });
  assert.equal(next.data.cmd.setpoint, 22);
});

test("Authorized operator and legacy device can complete a command", async (t) => {
  const { request, telemetry } = await setup(t);
  assert.equal((await request("/api/esp", { body: telemetry(), token: LIVING })).status, 200);
  const queued = await request("/api/server", {
    token: OPERATOR, body: { id: "Living", cmd: { setpoint: 25 } },
  });
  assert.equal(queued.status, 200);
  const esp = await request("/api/esp", { body: telemetry(), token: LIVING });
  assert.equal(esp.data.cmd.setpoint, 25);
  const history = await request("/api/history?deviceId=Living&from=" + (Date.now() - 60000) + "&to=" + (Date.now() + 60000), { token: OPERATOR });
  assert.equal(history.status, 200);
  assert.equal(history.data.ok, true);
});

test("Authorized V2 device can acknowledge a command with its token", async (t) => {
  const { request, telemetry } = await setup(t);
  const body = telemetry({ protocolVersion: 2, bootId: "test-boot", settingsRevision: 0 });
  assert.equal((await request("/api/esp", { body, token: LIVING })).status, 200);
  const queued = await request("/api/server", { token: OPERATOR, body: { id: "Living", cmd: { setpoint: 25 } } });
  assert.equal(queued.status, 200);
  const delivery = await request("/api/esp", { body, token: LIVING });
  assert.equal(delivery.data.command.commandId, queued.data.commandStatus.commandId);
  const ack = { ...body, setpoint: 25, settingsRevision: 1, ack: {
    commandId: delivery.data.command.commandId, status: "applied", settingsPersisted: true,
  }};
  assert.equal((await request("/api/esp", { body: ack, token: CORIDOR })).status, 401);
  assert.equal((await request("/api/esp", { body: ack, token: LIVING })).status, 200);
  const poll = await request("/api/server", { token: OPERATOR, body: { id: "Living" } });
  assert.equal(poll.data.commandStatus.status, "applied");
});
