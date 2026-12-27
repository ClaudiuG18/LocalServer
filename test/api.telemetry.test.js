const { test } = require("node:test");
const assert = require("node:assert/strict");

const { createApp } = require("../server");

const { openDatabase } = require("../src/database/database");

const { DeviceRepository } = require("../src/repositories/device.repository");
const { CommandRepository } = require("../src/repositories/command.repository");
const {
  TelemetryRepository,
} = require("../src/repositories/telemetry.repository");

const START = 1800000000000;

// =====================================================
// HELPERS
// =====================================================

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
    protocolVersion: 2,
    bootId: "test-boot-id",
    settingsRevision: 0,
    ...overrides,
  };
}

async function setup(t) {
  const db = openDatabase(":memory:");

  const devices = new DeviceRepository(db);
  const telemetry = new TelemetryRepository(db);

  let now = START;
  let server;

  t.after(async () => {
    try {
      if (server?.listening) {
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

  const app = createApp(db, {
    clock: () => now,
  });

  await new Promise((resolve, reject) => {
    server = app.listen(0, "127.0.0.1", resolve);
    server.once("error", reject);
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;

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
  async function get(path) {
    const response = await fetch(`${baseUrl}${path}`);

    return {
      status: response.status,
      data: await response.json(),
    };
  }
  return {
    db,
    devices,
    telemetry,
    post,
    get,
    advanceTime: (milliseconds) => {
      now += milliseconds;
    },
  };
}

// =====================================================
// CURRENT STATE AND HISTORY
// =====================================================

test("API updates current telemetry and samples history", async (t) => {
  const { devices, telemetry, post, advanceTime } = await setup(t);

  const first = await post("/api/esp", createTelemetry());

  assert.equal(first.status, 200);

  advanceTime(10000);

  const second = await post(
    "/api/esp",
    createTelemetry({
      temp: 22,
      rawTemp: 27,
    }),
  );

  assert.equal(second.status, 200);

  // Current state is updated immediately.

  assert.equal(devices.findById("Test1").temp, 22);

  // History retains the first sample.

  let history = telemetry.findByDevice("Test1", START, START + 120000);

  assert.equal(history.length, 1);
  assert.equal(history[0].temp, 21.5);

  // Move to the next minute.

  advanceTime(50000);

  const third = await post(
    "/api/esp",
    createTelemetry({
      temp: 22.5,
      rawTemp: 27.5,
    }),
  );

  assert.equal(third.status, 200);

  history = telemetry.findByDevice("Test1", START, START + 120000);

  assert.equal(history.length, 2);
  assert.equal(history[1].temp, 22.5);
});

// =====================================================
// INVALID TELEMETRY
// =====================================================

test("Invalid telemetry does not modify the database", async (t) => {
  const { devices, telemetry, post } = await setup(t);

  const result = await post(
    "/api/esp",
    createTelemetry({
      relay: 2,
    }),
  );

  assert.equal(result.status, 400);

  assert.equal(devices.count(), 0);

  const history = telemetry.findByDevice("Test1", START, START + 60000);

  assert.equal(history.length, 0);
});

// =====================================================
// TRANSACTION ROLLBACK - EXISTING DEVICE
// =====================================================

test("History failure rolls back current device update", async (t) => {
  const { db, devices, telemetry, post, advanceTime } = await setup(t);

  const first = await post("/api/esp", createTelemetry());

  assert.equal(first.status, 200);

  advanceTime(60000);

  // Simulate a database write failure.

  db.exec(`
      CREATE TRIGGER simulate_history_failure
      BEFORE INSERT ON telemetry_history
      BEGIN
        SELECT RAISE(
          ABORT,
          'Simulated telemetry failure'
        );
      END;
    `);

  const failed = await post(
    "/api/esp",
    createTelemetry({
      temp: 28,
      rawTemp: 33,
    }),
  );

  assert.equal(failed.status, 503);

  // Current device state must remain unchanged.

  assert.equal(devices.findById("Test1").temp, 21.5);

  assert.equal(devices.findById("Test1").lastUpdate, START);

  const history = telemetry.findByDevice("Test1", START, START + 120000);

  assert.equal(history.length, 1);
  assert.equal(history[0].temp, 21.5);

  // Remove failure and verify recovery.

  db.exec(`
      DROP TRIGGER simulate_history_failure;
    `);

  const recovered = await post(
    "/api/esp",
    createTelemetry({
      temp: 28,
      rawTemp: 33,
    }),
  );

  assert.equal(recovered.status, 200);

  assert.equal(devices.findById("Test1").temp, 28);

  assert.equal(
    telemetry.findByDevice("Test1", START, START + 120000).length,
    2,
  );
});

// =====================================================
// TRANSACTION ROLLBACK - NEW DEVICE
// =====================================================

test("History failure prevents partial device registration", async (t) => {
  const { db, devices, telemetry, post } = await setup(t);

  db.exec(`
      CREATE TRIGGER simulate_history_failure
      BEFORE INSERT ON telemetry_history
      BEGIN
        SELECT RAISE(
          ABORT,
          'Simulated telemetry failure'
        );
      END;
    `);

  const result = await post("/api/esp", createTelemetry());

  assert.equal(result.status, 503);

  assert.equal(devices.count(), 0);

  assert.equal(devices.findById("Test1"), null);

  assert.equal(telemetry.findByDevice("Test1", START, START + 60000).length, 0);

  const status = await post("/api/server", {});

  assert.deepEqual(status.data.rooms, []);
});

// =====================================================
// HISTORY API HELPERS
// =====================================================

function historyPath(
  deviceId,
  from = START,
  to = START + 180000,
  limit = 1440,
) {
  const params = new URLSearchParams({
    deviceId,
    from,
    to,
    limit,
  });

  return `/api/history?${params}`;
}

// =====================================================
// REQUIRED PARAMETERS
// =====================================================

test("History API rejects missing parameters", async (t) => {
  const { get } = await setup(t);

  const missingDevice = await get("/api/history");

  assert.equal(missingDevice.status, 400);

  const missingRange = await get("/api/history?deviceId=Test1");

  assert.equal(missingRange.status, 400);
});

// =====================================================
// INVALID TIME RANGE
// =====================================================

test("History API rejects invalid timestamps", async (t) => {
  const { get } = await setup(t);

  const invalid = await get(historyPath("Test1", "invalid", START + 60000));

  assert.equal(invalid.status, 400);

  const reversed = await get(historyPath("Test1", START + 60000, START));

  assert.equal(reversed.status, 400);

  const duplicate = await get(historyPath("Test1") + `&from=${START}`);

  assert.equal(duplicate.status, 400);
});

// =====================================================
// QUERY LIMITS
// =====================================================

test("History API enforces range and result limits", async (t) => {
  const { get } = await setup(t);

  const excessiveRange = await get(
    historyPath("Test1", START, START + 32 * 86400000),
  );

  assert.equal(excessiveRange.status, 400);

  const excessiveLimit = await get(
    historyPath("Test1", START, START + 60000, 5001),
  );

  assert.equal(excessiveLimit.status, 400);

  const zeroLimit = await get(historyPath("Test1", START, START + 60000, 0));

  assert.equal(zeroLimit.status, 400);
});

// =====================================================
// UNKNOWN DEVICE
// =====================================================

test("History API returns 404 for an unknown device", async (t) => {
  const { get } = await setup(t);

  const result = await get(historyPath("UnknownDevice"));

  assert.equal(result.status, 404);
  assert.equal(result.data.ok, false);
});

// =====================================================
// DEVICE ISOLATION AND TIME RANGE
// =====================================================

test("History API isolates devices and filters time ranges", async (t) => {
  const { post, get, advanceTime } = await setup(t);

  await post(
    "/api/esp",
    createTelemetry({
      id: "Living",
      temp: 21,
    }),
  );

  await post(
    "/api/esp",
    createTelemetry({
      id: "Coridor",
      temp: 19,
    }),
  );

  advanceTime(60000);

  await post(
    "/api/esp",
    createTelemetry({
      id: "Living",
      temp: 22,
    }),
  );

  const result = await get(historyPath("Living", START, START + 60000));

  assert.equal(result.status, 200);
  assert.equal(result.data.count, 1);

  assert.equal(result.data.samples[0].deviceId, "Living");

  assert.equal(result.data.samples[0].temp, 21);

  assert.equal(result.data.hasMore, false);
  assert.equal(result.data.nextFrom, null);
});

// =====================================================
// PAGINATION
// =====================================================

test("History API supports pagination without duplicates", async (t) => {
  const { post, get, advanceTime } = await setup(t);

  for (let i = 0; i < 3; i++) {
    await post(
      "/api/esp",
      createTelemetry({
        temp: 21 + i,
      }),
    );

    advanceTime(60000);
  }

  const first = await get(historyPath("Test1", START, START + 180000, 2));

  assert.equal(first.status, 200);
  assert.equal(first.data.count, 2);
  assert.equal(first.data.hasMore, true);

  assert.equal(first.data.nextFrom, START + 60001);

  const second = await get(
    historyPath("Test1", first.data.nextFrom, START + 180000, 2),
  );

  assert.equal(second.status, 200);
  assert.equal(second.data.count, 1);
  assert.equal(second.data.hasMore, false);
  assert.equal(second.data.nextFrom, null);

  const temperatures = [...first.data.samples, ...second.data.samples].map(
    (sample) => sample.temp,
  );

  assert.deepEqual(temperatures, [21, 22, 23]);
});

// =====================================================
// EMPTY HISTORY
// =====================================================

test("History API returns an empty result for a known device", async (t) => {
  const { post, get } = await setup(t);

  await post("/api/esp", createTelemetry());

  const result = await get(historyPath("Test1", START + 60000, START + 120000));

  assert.equal(result.status, 200);
  assert.equal(result.data.count, 0);
  assert.deepEqual(result.data.samples, []);
  assert.equal(result.data.hasMore, false);
  assert.equal(result.data.nextFrom, null);
});

// =====================================================
// COMMAND TEST HELPERS
// =====================================================

function blockCommandEvent(db, eventType) {
  assert.ok(["queued", "sent", "acknowledged"].includes(eventType));

  db.exec(`
    CREATE TRIGGER simulate_command_failure
    BEFORE INSERT ON command_events
    WHEN NEW.event_type = '${eventType}'
    BEGIN
      SELECT RAISE(
        ABORT,
        'Simulated command storage failure'
      );
    END;
  `);
}

function unblockCommandEvent(db) {
  db.exec(`
    DROP TRIGGER simulate_command_failure;
  `);
}

// =====================================================
// COMMAND LIFECYCLE PERSISTENCE
// =====================================================

test("API persists command lifecycle and retries", async (t) => {
  const { db, post, advanceTime } = await setup(t);

  const repository = new CommandRepository(db);

  await post("/api/esp", createTelemetry());

  const queued = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  assert.equal(queued.status, 200);

  const commandId = queued.data.commandStatus.commandId;

  assert.equal(repository.findById(commandId).status, "pending");

  advanceTime(10000);

  const sent = await post("/api/esp", createTelemetry());

  assert.equal(sent.data.command.commandId, commandId);

  advanceTime(10000);

  const retry = await post("/api/esp", createTelemetry());

  assert.equal(retry.data.command.commandId, commandId);

  advanceTime(10000);

  const applied = await post(
    "/api/esp",
    createTelemetry({
      setpoint: 25,
      settingsRevision: 1,

      ack: {
        commandId,
        status: "applied",
        settingsPersisted: true,
      },
    }),
  );

  assert.equal(applied.status, 200);
  assert.equal(applied.data.command, null);

  const stored = repository.findById(commandId);

  assert.equal(stored.status, "applied");
  assert.equal(stored.attempts, 2);
  assert.equal(stored.settingsPersisted, true);

  assert.deepEqual(
    repository.findEvents(commandId).map((event) => event.eventType),
    ["queued", "sent", "retry", "acknowledged"],
  );
});

// =====================================================
// QUEUE FAILURE
// =====================================================

test("Command queue storage failure leaves no active command", async (t) => {
  const { db, post } = await setup(t);

  const repository = new CommandRepository(db);

  await post("/api/esp", createTelemetry());

  blockCommandEvent(db, "queued");

  const failed = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  assert.equal(failed.status, 503);

  assert.equal(repository.findByDevice("Test1").length, 0);

  const status = await post("/api/server", {
    id: "Test1",
  });

  assert.equal(status.data.commandStatus, null);

  unblockCommandEvent(db);

  const recovered = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  assert.equal(recovered.status, 200);

  assert.equal(recovered.data.commandStatus.status, "pending");
});

// =====================================================
// DELIVERY FAILURE
// =====================================================

test("Command delivery is blocked when persistence fails", async (t) => {
  const { db, post } = await setup(t);

  const repository = new CommandRepository(db);

  await post("/api/esp", createTelemetry());

  const queued = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  const commandId = queued.data.commandStatus.commandId;

  blockCommandEvent(db, "sent");

  const failed = await post("/api/esp", createTelemetry());

  assert.equal(failed.status, 503);

  assert.equal(failed.data.command, undefined);

  const stored = repository.findById(commandId);

  assert.equal(stored.status, "pending");
  assert.equal(stored.attempts, 0);

  const status = await post("/api/server", {
    id: "Test1",
  });

  assert.equal(status.data.commandStatus.status, "pending");

  assert.equal(status.data.commandStatus.attempts, 0);

  unblockCommandEvent(db);

  const recovered = await post("/api/esp", createTelemetry());

  assert.equal(recovered.status, 200);

  assert.equal(recovered.data.command.commandId, commandId);

  assert.equal(repository.findById(commandId).attempts, 1);
});

// =====================================================
// ACKNOWLEDGEMENT FAILURE
// =====================================================

test("Failed ACK persistence leaves the command unconfirmed by backend", async (t) => {
  const { db, post } = await setup(t);

  const repository = new CommandRepository(db);

  await post("/api/esp", createTelemetry());

  const queued = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  const commandId = queued.data.commandStatus.commandId;

  await post("/api/esp", createTelemetry());

  blockCommandEvent(db, "acknowledged");

  const acknowledgement = createTelemetry({
    setpoint: 25,
    settingsRevision: 1,

    ack: {
      commandId,
      status: "applied",
      settingsPersisted: true,
    },
  });

  const failed = await post("/api/esp", acknowledgement);

  assert.equal(failed.status, 503);

  assert.equal(repository.findById(commandId).status, "sent");

  const status = await post("/api/server", {
    id: "Test1",
  });

  assert.equal(status.data.commandStatus.status, "sent");

  unblockCommandEvent(db);

  // ESP repeats the same acknowledgement.

  const recovered = await post("/api/esp", acknowledgement);

  assert.equal(recovered.status, 200);
  assert.equal(recovered.data.command, null);

  const stored = repository.findById(commandId);

  assert.equal(stored.status, "applied");
  assert.equal(stored.attempts, 1);
  assert.equal(stored.settingsPersisted, true);
});

// =====================================================
// CONFLICT AND EXPIRATION HISTORY
// =====================================================

test("API persists conflict and expiration events", async (t) => {
  const { db, post, advanceTime } = await setup(t);

  const repository = new CommandRepository(db);

  await post("/api/esp", createTelemetry());

  const first = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  const firstId = first.data.commandStatus.commandId;

  // A local settings change invalidates
  // the pending remote command.

  await post(
    "/api/esp",
    createTelemetry({
      settingsRevision: 1,
      setpoint: 20,
    }),
  );

  assert.equal(repository.findById(firstId).status, "cancelled");

  assert.equal(repository.findById(firstId).reason, "revision_changed");

  assert.equal(repository.findEvents(firstId).at(-1).eventType, "conflict");

  // Create a different command and expire it.

  const second = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 26 },
  });

  const secondId = second.data.commandStatus.commandId;

  advanceTime(60000);

  await post("/api/server", {
    id: "Test1",
  });

  assert.equal(repository.findById(secondId).status, "expired");

  assert.equal(repository.findEvents(secondId).at(-1).eventType, "expired");
});

// =====================================================
// COMMAND HISTORY - INVALID PARAMETERS
// =====================================================

test("Command history API rejects invalid parameters", async (t) => {
  const { get } = await setup(t);

  const paths = [
    "/api/commands",

    "/api/commands?deviceId=Test1&limit=0",

    "/api/commands?deviceId=Test1&limit=1001",

    "/api/commands?deviceId=Test1&limit=abc",

    "/api/commands?deviceId=Test1&limit=5&limit=10",
  ];

  for (const path of paths) {
    const result = await get(path);

    assert.equal(result.status, 400);
    assert.equal(result.data.ok, false);
  }
});

// =====================================================
// UNKNOWN DEVICE OR COMMAND
// =====================================================

test("Command history API rejects unknown devices and commands", async (t) => {
  const { get } = await setup(t);

  const device = await get("/api/commands?deviceId=UnknownDevice");

  assert.equal(device.status, 404);

  const command = await get("/api/commands/unknown-command");

  assert.equal(command.status, 404);

  const invalid = await get("/api/commands/%20");

  assert.equal(invalid.status, 400);
});

// =====================================================
// EMPTY COMMAND HISTORY
// =====================================================

test("Command history API returns empty history for a new device", async (t) => {
  const { post, get } = await setup(t);

  await post("/api/esp", createTelemetry());

  const result = await get("/api/commands?deviceId=Test1");

  assert.equal(result.status, 200);
  assert.equal(result.data.count, 0);
  assert.deepEqual(result.data.commands, []);
});

// =====================================================
// DEVICE ISOLATION AND RESULT LIMIT
// =====================================================

test("Command history API isolates devices and limits results", async (t) => {
  const { post, get, advanceTime } = await setup(t);

  await post("/api/esp", createTelemetry());

  const first = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 24 },
  });

  assert.equal(first.status, 200);

  const firstId = first.data.commandStatus.commandId;

  await post("/api/esp", createTelemetry());

  await post(
    "/api/esp",
    createTelemetry({
      setpoint: 24,
      settingsRevision: 1,

      ack: {
        commandId: firstId,
        status: "applied",
        settingsPersisted: true,
      },
    }),
  );

  advanceTime(1000);

  const second = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  assert.equal(second.status, 200);

  await post(
    "/api/esp",
    createTelemetry({
      id: "Living",
    }),
  );

  const other = await post("/api/server", {
    id: "Living",
    cmd: { setpoint: 23 },
  });

  assert.equal(other.status, 200);

  const limited = await get("/api/commands?deviceId=Test1&limit=1");

  assert.equal(limited.status, 200);
  assert.equal(limited.data.count, 1);

  assert.equal(
    limited.data.commands[0].commandId,
    second.data.commandStatus.commandId,
  );

  const all = await get("/api/commands?deviceId=Test1");

  assert.equal(all.data.count, 2);

  assert.ok(all.data.commands.every((command) => command.deviceId === "Test1"));
});

// =====================================================
// COMMAND DETAILS
// =====================================================

test("Command details API returns command and lifecycle events", async (t) => {
  const { post, get } = await setup(t);

  await post("/api/esp", createTelemetry());

  const queued = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  const commandId = queued.data.commandStatus.commandId;

  await post("/api/esp", createTelemetry());

  await post(
    "/api/esp",
    createTelemetry({
      setpoint: 25,
      settingsRevision: 1,

      ack: {
        commandId,
        status: "applied",
        settingsPersisted: false,
      },
    }),
  );

  const result = await get(`/api/commands/${commandId}`);

  assert.equal(result.status, 200);

  assert.equal(result.data.command.status, "applied");

  assert.equal(result.data.command.settingsPersisted, false);

  assert.equal(result.data.command.values.setpoint, 25);

  assert.deepEqual(
    result.data.events.map((event) => event.eventType),
    ["queued", "sent", "acknowledged"],
  );
});

// =====================================================
// EXPIRATION DURING HISTORY QUERY
// =====================================================

test("Command history queries refresh expired command state", async (t) => {
  const { post, get, advanceTime } = await setup(t);

  await post("/api/esp", createTelemetry());

  await post(
    "/api/esp",
    createTelemetry({
      id: "Living",
    }),
  );

  const first = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });

  const second = await post("/api/server", {
    id: "Living",
    cmd: { setpoint: 26 },
  });

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);

  advanceTime(60000);

  // Check expiration through command list.

  const list = await get("/api/commands?deviceId=Test1");

  assert.equal(list.status, 200);

  assert.equal(list.data.commands[0].status, "expired");

  // Check expiration through command details.

  const details = await get(
    `/api/commands/${second.data.commandStatus.commandId}`,
  );

  assert.equal(details.status, 200);

  assert.equal(details.data.command.status, "expired");

  assert.equal(details.data.events.at(-1).eventType, "expired");
});

test("Out-of-range settings telemetry preserves device state, history and pending command", async (t) => {
  const { devices, telemetry, post, advanceTime } = await setup(t);

  advanceTime(59000);
  assert.equal((await post("/api/esp", createTelemetry())).status, 200);
  const queued = await post("/api/server", {
    id: "Test1",
    cmd: { setpoint: 25 },
  });
  assert.equal(queued.status, 200);
  assert.equal(queued.data.commandStatus.status, "pending");

  advanceTime(1000);

  for (const invalid of [
    { setpoint: 31 },
    { calibTemp: -21 },
    { hyst: 0.3 },
  ]) {
    const result = await post("/api/esp", createTelemetry(invalid));
    assert.equal(result.status, 400);
  }

  const stored = devices.findById("Test1");
  assert.equal(stored.setpoint, 22);
  assert.equal(stored.calibTemp, -5);
  assert.equal(stored.hyst, 0.5);
  assert.equal(stored.lastUpdate, START + 59000);

  assert.equal(telemetry.findByDevice("Test1", START, START + 120000).length, 1);

  const poll = await post("/api/server", { id: "Test1" });
  assert.equal(poll.data.commandStatus.commandId, queued.data.commandStatus.commandId);
  assert.equal(poll.data.commandStatus.status, "pending");
  assert.equal(poll.data.commandStatus.attempts, 0);
});

test("History persists ACK timeout as unconfirmed and ignores late ACK without retry", async (t) => {
  const { db, post, get, advanceTime } = await setup(t);
  const repository = new CommandRepository(db);
  await post("/api/esp", createTelemetry());
  const queued = await post("/api/server", { id: "Test1", cmd: { setpoint: 25 } });
  assert.equal(queued.status, 200);
  const commandId = queued.data.commandStatus.commandId;

  const sent = await post("/api/esp", createTelemetry());
  assert.equal(sent.data.command.commandId, commandId);
  advanceTime(60000);

  const details = await get(`/api/commands/${commandId}`);
  assert.equal(details.status, 200);
  assert.equal(details.data.command.status, "unconfirmed");
  assert.equal(details.data.command.reason, "ack_timeout");
  assert.equal(details.data.command.attempts, 1);
  assert.equal(details.data.events.at(-1).eventType, "ack_timeout");

  const late = await post("/api/esp", createTelemetry({
    setpoint: 25,
    settingsRevision: 1,
    ack: { commandId, status: "applied", settingsPersisted: true },
  }));
  assert.equal(late.status, 200);
  assert.equal(late.data.command, null);
  assert.equal(repository.findById(commandId).status, "unconfirmed");
  assert.deepEqual(repository.findEvents(commandId).map((event) => event.eventType),
    ["queued", "sent", "ack_timeout"]);

  // Current device state still reflects the actual subsequent telemetry.
  const poll = await post("/api/server", { id: "Test1" });
  assert.equal(poll.data.rooms.find((room) => room.id === "Test1").setpoint, 25);
});
