const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");

const { createApp } = require("../server");

const { openDatabase } = require("../src/database/database");

const db = openDatabase(":memory:");
const app = createApp(db);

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
  try {
    if (server) {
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
function createV2Telemetry(id, overrides = {}) {
  return createTelemetry(id, {
    protocolVersion: 2,
    bootId: "boot-1",
    settingsRevision: 10,
    ...overrides,
  });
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
  await post("/api/esp", createTelemetry("Test-NumericString"));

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
// =====================================================
// TC-API-13
// =====================================================

test("Website receives firmware and device diagnostics", async () => {
  const id = "Test-Diagnostics";

  await post(
    "/api/esp",
    createTelemetry(id, {
      firmwareVersion: "0.1.0-dev",
      gitCommit: "6c0b875",
      gitDirty: false,
      sensorStatus: "ok",
      sensorValid: true,
      settingsPersisted: true,
      storageStatus: "saved",
    }),
  );

  const result = await post("/api/server", {});

  const room = result.data.rooms.find((item) => item.id === id);

  assert.ok(room);
  assert.equal(room.firmwareVersion, "0.1.0-dev");
  assert.equal(room.gitCommit, "6c0b875");
  assert.equal(room.gitDirty, false);
  assert.equal(room.sensorValid, true);
  assert.equal(room.settingsPersisted, true);
  assert.equal(room.storageStatus, "saved");
  assert.equal(room.online, true);
  assert.ok(room.ageMs >= 0);
});

// =====================================================
// TC-API-14
// =====================================================

test("Legacy device remains compatible without diagnostics", async () => {
  const id = "Test-LegacyDiagnostics";

  await post(
    "/api/esp",
    createTelemetry(id, {
      hyst: 0.3,
    }),
  );

  const result = await post("/api/server", {});

  const room = result.data.rooms.find((item) => item.id === id);

  assert.ok(room);
  assert.equal(room.online, true);
  assert.equal(room.hyst, 0.3);
  assert.equal(room.firmwareVersion, null);
  assert.equal(room.sensorValid, null);
  assert.equal(room.sensorStatus, "unknown");
});

// =====================================================
// TC-API-15
// =====================================================

test("Invalid telemetry preserves previous device state and pending command", async () => {
  const id = "Test-InvalidTelemetry";

  await post(
    "/api/esp",
    createTelemetry(id, {
      temp: 21,
    }),
  );

  await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
    },
  });

  const invalid = await post(
    "/api/esp",
    createTelemetry(id, {
      temp: "invalid",
    }),
  );

  assert.equal(invalid.status, 400);

  const website = await post("/api/server", {
    id,
  });

  const room = website.data.rooms.find((item) => item.id === id);

  assert.equal(room.temp, 21);
  assert.equal(website.data.cmd.setpoint, 25);
});

// =====================================================
// TC-API-16
// =====================================================

test("Device can be online with a sensor fault", async () => {
  const id = "Test-SensorFault";

  const esp = await post(
    "/api/esp",
    createTelemetry(id, {
      temp: null,
      rawTemp: null,
      hum: null,
      relay: 0,
      sensorStatus: "unavailable",
      sensorValid: false,
    }),
  );

  assert.equal(esp.status, 200);

  const website = await post("/api/server", {});

  const room = website.data.rooms.find((item) => item.id === id);

  assert.equal(room.online, true);
  assert.equal(room.sensorValid, false);
  assert.equal(room.sensorStatus, "unavailable");
  assert.equal(room.temp, null);
  assert.equal(room.relay, 0);
});
// =====================================================
// TC-API-17
// =====================================================

test("Protocol v2 device registers without pending command", async () => {
  const id = "Test-V2-Registration";

  const result = await post("/api/esp", createV2Telemetry(id));

  assert.equal(result.status, 200);
  assert.equal(result.data.protocolVersion, 2);
  assert.equal(result.data.command, null);
});

// =====================================================
// TC-API-18
// =====================================================

test("Protocol v2 command is retried with same ID", async () => {
  const id = "Test-V2-Retry";

  await post("/api/esp", createV2Telemetry(id));

  const queued = await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
      calibTemp: -2,
    },
  });

  assert.equal(queued.status, 200);
  assert.equal(queued.data.commandStatus.status, "pending");

  const first = await post("/api/esp", createV2Telemetry(id));

  const second = await post("/api/esp", createV2Telemetry(id));

  assert.equal(first.data.command.commandId, second.data.command.commandId);

  assert.deepEqual(second.data.command.values, {
    setpoint: 25,
    calibTemp: -2,
  });

  const website = await post("/api/server", { id });

  assert.equal(website.data.commandStatus.attempts, 2);

  assert.equal(website.data.commandStatus.status, "sent");
});

// =====================================================
// TC-API-19
// =====================================================

test("Protocol v2 ACK completes command with persistence status", async () => {
  const id = "Test-V2-ACK";

  await post("/api/esp", createV2Telemetry(id));

  await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
    },
  });

  const sent = await post("/api/esp", createV2Telemetry(id));

  const ack = await post(
    "/api/esp",
    createV2Telemetry(id, {
      setpoint: 25,
      settingsRevision: 11,
      settingsPersisted: false,
      ack: {
        commandId: sent.data.command.commandId,
        status: "applied",
        settingsPersisted: false,
      },
    }),
  );

  assert.equal(ack.data.command, null);

  const website = await post("/api/server", { id });

  assert.equal(website.data.commandStatus.status, "applied");

  assert.equal(website.data.commandStatus.settingsPersisted, false);

  assert.deepEqual(website.data.cmd, {});

  const room = website.data.rooms.find((item) => item.id === id);

  assert.equal(room.setpoint, 25);
});

// =====================================================
// TC-API-20
// =====================================================

test("Protocol v2 ignores acknowledgement with incorrect ID", async () => {
  const id = "Test-V2-WrongACK";

  await post("/api/esp", createV2Telemetry(id));

  await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
    },
  });

  const first = await post("/api/esp", createV2Telemetry(id));

  const second = await post(
    "/api/esp",
    createV2Telemetry(id, {
      ack: {
        commandId: "incorrect-id",
        status: "applied",
        settingsPersisted: true,
      },
    }),
  );

  assert.equal(second.data.command.commandId, first.data.command.commandId);
});

// =====================================================
// TC-API-21
// =====================================================

test("Local settings revision cancels pending remote command", async () => {
  const id = "Test-V2-LocalConflict";

  await post("/api/esp", createV2Telemetry(id));

  await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
    },
  });

  const esp = await post(
    "/api/esp",
    createV2Telemetry(id, {
      setpoint: 22,
      settingsRevision: 11,
    }),
  );

  assert.equal(esp.data.command, null);

  const website = await post("/api/server", { id });

  assert.equal(website.data.commandStatus.status, "cancelled");

  const room = website.data.rooms.find((item) => item.id === id);

  assert.equal(room.setpoint, 22);
});

// =====================================================
// TC-API-22
// =====================================================

test("Device restart prevents outdated command retry", async () => {
  const id = "Test-V2-BootConflict";

  await post("/api/esp", createV2Telemetry(id));

  await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
    },
  });

  await post("/api/esp", createV2Telemetry(id));

  const restarted = await post(
    "/api/esp",
    createV2Telemetry(id, {
      bootId: "boot-2",
      settingsRevision: 0,
    }),
  );

  assert.equal(restarted.data.command, null);

  const website = await post("/api/server", { id });

  assert.equal(website.data.commandStatus.status, "unconfirmed");

  assert.equal(website.data.commandStatus.reason, "boot_changed");
});

// =====================================================
// TC-API-23
// =====================================================

test("Second pending command returns HTTP 409", async () => {
  const id = "Test-V2-Busy";

  await post("/api/esp", createV2Telemetry(id));

  await post("/api/server", {
    id,
    cmd: {
      setpoint: 25,
    },
  });

  const second = await post("/api/server", {
    id,
    cmd: {
      setpoint: 27,
    },
  });

  assert.equal(second.status, 409);
  assert.equal(second.data.ok, false);

  const website = await post("/api/server", { id });

  assert.equal(website.data.commandStatus.values.setpoint, 25);
});

// =====================================================
// TC-API-24
// =====================================================

test("Invalid protocol metadata is rejected", async () => {
  const id = "Test-V2-Invalid";

  const invalidBoot = await post(
    "/api/esp",
    createV2Telemetry(id, {
      bootId: "",
    }),
  );

  assert.equal(invalidBoot.status, 400);

  const invalidRevision = await post(
    "/api/esp",
    createV2Telemetry(id, {
      settingsRevision: -1,
    }),
  );

  assert.equal(invalidRevision.status, 400);

  const unknownVersion = await post(
    "/api/esp",
    createV2Telemetry(id, {
      protocolVersion: 3,
    }),
  );

  assert.equal(unknownVersion.status, 400);
});
