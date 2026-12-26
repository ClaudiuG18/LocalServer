const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const app = require("../server");

// =====================================================
// TEST SERVER
// =====================================================

let server;
let baseUrl;

before(async () => {
  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", resolve);
    server.once("error", reject);
  });

  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (!server) return;

  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
});

// =====================================================
// HELPERS
// =====================================================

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

function createTelemetry(id, overrides = {}) {
  return {
    id,
    temp: 21,
    rawTemp: 25,
    hum: 45,
    setpoint: 23,
    calibTemp: -4,
    hyst: 0.5,
    relay: 1,
    ...overrides,
  };
}

// =====================================================
// TC-API-01
// =====================================================

test("GET /api returns server status", async () => {
  const response = await fetch(`${baseUrl}/api`);

  assert.equal(response.status, 200);

  const data = await response.json();

  assert.equal(data.app, "merge");
});

// =====================================================
// TC-API-02
// =====================================================

test("ESP telemetry without ID is rejected", async () => {
  const result = await post("/api/esp", {
    temp: 21,
  });

  assert.equal(result.status, 400);
  assert.equal(result.data.ok, false);
  assert.equal(result.data.error, "Missing ESP id");
});

// =====================================================
// TC-API-03
// =====================================================

test("ESP telemetry is stored and returned to website", async () => {
  const telemetry = createTelemetry("Test-Telemetry");

  const esp = await post("/api/esp", telemetry);

  assert.equal(esp.status, 200);
  assert.equal(esp.data.ok, true);

  const website = await post("/api/server", {});

  assert.equal(website.status, 200);

  const room = website.data.rooms.find((item) => item.id === telemetry.id);

  assert.ok(room);

  for (const [key, value] of Object.entries(telemetry)) {
    assert.equal(room[key], value);
  }

  assert.equal(typeof room.lastUpdate, "number");
});

// =====================================================
// TC-API-04
// =====================================================

test("ESP receives its own settings when no command is pending", async () => {
  const telemetry = createTelemetry("Test-NoCommand");

  const result = await post("/api/esp", telemetry);

  assert.equal(result.status, 200);

  assert.deepEqual(result.data.cmd, {
    setpoint: 23,
    calibTemp: -4,
  });
});

// =====================================================
// TC-API-05
// =====================================================

test("Website command is delivered to ESP", async () => {
  const id = "Test-Command";

  await post("/api/esp", createTelemetry(id));

  const website = await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
      calibTemp: -2,
    },
  });

  assert.equal(website.status, 200);

  assert.deepEqual(website.data.cmd, {
    setpoint: 25,
    calibTemp: -2,
  });

  const esp = await post("/api/esp", createTelemetry(id));

  assert.deepEqual(esp.data.cmd, {
    setpoint: 25,
    calibTemp: -2,
  });
});

// =====================================================
// TC-API-06
// =====================================================

test("Delivered legacy command does not overwrite later local settings", async () => {
  const id = "Test-LocalControl";

  await post("/api/esp", createTelemetry(id));

  await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
    },
  });

  const first = await post("/api/esp", createTelemetry(id));

  assert.equal(first.data.cmd.setpoint, 25);

  // Simulate a later setting change via the LAN app.

  const second = await post(
    "/api/esp",
    createTelemetry(id, {
      setpoint: 22,
    }),
  );

  assert.equal(second.data.cmd.setpoint, 22);
});

// =====================================================
// TC-API-07
// =====================================================

test("Invalid JSON is rejected", async () => {
  const response = await fetch(`${baseUrl}/api/esp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: '{"id":',
  });

  assert.equal(response.status, 400);
});

// =====================================================
// TC-API-08
// =====================================================

test("Website rejects out-of-range setpoint", async () => {
  const result = await post("/api/server", {
    id: "Test-InvalidSetpoint",
    cmd: {
      setpoint: 35,
    },
  });

  assert.equal(result.status, 400);
  assert.equal(result.data.ok, false);
});

// =====================================================
// TC-API-09
// =====================================================

test("Website rejects out-of-range calibration", async () => {
  const result = await post("/api/server", {
    id: "Test-InvalidCalibration",
    cmd: {
      calibTemp: -21,
    },
  });

  assert.equal(result.status, 400);
  assert.equal(result.data.ok, false);
});

// =====================================================
// TC-API-10
// =====================================================

test("Invalid command does not overwrite pending command", async () => {
  const id = "Test-AtomicCommand";

  await post("/api/esp", createTelemetry(id));

  await post("/api/server", {
    id,
    cmd: {
      setpoint: 24,
    },
  });

  const invalid = await post("/api/server", {
    id,
    cmd: {
      setpoint: 29,
      calibTemp: 21,
    },
  });

  assert.equal(invalid.status, 400);

  const esp = await post("/api/esp", createTelemetry(id));

  assert.equal(esp.data.cmd.setpoint, 24);
  assert.equal(esp.data.cmd.calibTemp, -4);
});

// =====================================================
// TC-API-11
// =====================================================

test("Website normalizes numeric strings", async () => {
  const result = await post("/api/server", {
    id: "Test-NumericString",
    cmd: {
      setpoint: "23.5",
      calibTemp: "-2.5",
    },
  });

  assert.equal(result.status, 200);

  assert.deepEqual(result.data.cmd, {
    setpoint: 23.5,
    calibTemp: -2.5,
  });
});

// =====================================================
// TC-API-12
// =====================================================

test("Website supports empty command polling", async () => {
  const result = await post("/api/server", {
    cmd: {},
  });

  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.data.rooms));
});
