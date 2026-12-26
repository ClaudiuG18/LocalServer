const { test } = require("node:test");
const assert = require("node:assert/strict");

const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const { createApp } = require("../server");

const { openDatabase } = require("../src/database/database");

// =====================================================
// HELPERS
// =====================================================

function temporaryDatabaseFile(t) {
  const directory = mkdtempSync(join(tmpdir(), "thermostat-api-"));

  t.after(() => {
    rmSync(directory, {
      recursive: true,
      force: true,
    });
  });

  return join(directory, "test.db");
}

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
    protocolVersion: 2,
    bootId: "test-boot-id",
    settingsRevision: 0,
    ...overrides,
  };
}

async function withServer(filename, callback) {
  const db = openDatabase(filename);

  let server;

  try {
    const app = createApp(db);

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

    await callback(post);
  } finally {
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
  }
}

// =====================================================
// PROTOCOL V2 RESTART PROTECTION
// =====================================================

test("Backend restart preserves devices but discards pending v2 commands", async (t) => {
  const filename = temporaryDatabaseFile(t);

  let oldCommandId;

  // First backend session.

  await withServer(filename, async (post) => {
    const telemetry = await post("/api/esp", createTelemetry());

    assert.equal(telemetry.status, 200);

    const queued = await post("/api/server", {
      id: "Test1",
      cmd: {
        setpoint: 27,
      },
    });

    assert.equal(queued.status, 200);

    assert.equal(queued.data.commandStatus.status, "pending");

    oldCommandId = queued.data.commandStatus.commandId;
  });

  // Second backend session.

  await withServer(filename, async (post) => {
    const result = await post("/api/server", {
      id: "Test1",
    });

    assert.equal(result.status, 200);

    const room = result.data.rooms.find((device) => device.id === "Test1");

    assert.ok(room);

    // Previous device data remains available.

    assert.equal(room.temp, 21.5);
    assert.equal(room.setpoint, 22);

    // Device sessions must be revalidated.

    assert.equal(room.online, false);

    // Old pending command is not restored.

    assert.equal(result.data.commandStatus, null);

    // Remote commands remain blocked.

    const blocked = await post("/api/server", {
      id: "Test1",
      cmd: {
        setpoint: 28,
      },
    });

    assert.equal(blocked.status, 409);

    // Fresh telemetry restores availability.

    const telemetry = await post("/api/esp", createTelemetry());

    assert.equal(telemetry.status, 200);
    assert.equal(telemetry.data.command, null);

    const online = await post("/api/server", {
      id: "Test1",
    });

    assert.equal(
      online.data.rooms.find((device) => device.id === "Test1").online,
      true,
    );

    // A new remote command is now permitted.

    const queued = await post("/api/server", {
      id: "Test1",
      cmd: {
        setpoint: 25,
      },
    });

    assert.equal(queued.status, 200);

    assert.equal(queued.data.commandStatus.status, "pending");

    assert.notEqual(queued.data.commandStatus.commandId, oldCommandId);
  });
});

// =====================================================
// LEGACY RESTART PROTECTION
// =====================================================

test("Backend restart discards pending legacy commands", async (t) => {
  const filename = temporaryDatabaseFile(t);

  const legacy = createTelemetry({
    protocolVersion: 1,
  });

  // First session: register and queue command.

  await withServer(filename, async (post) => {
    const telemetry = await post("/api/esp", legacy);

    assert.equal(telemetry.status, 200);

    const queued = await post("/api/server", {
      id: "Test1",
      cmd: {
        setpoint: 27,
      },
    });

    assert.equal(queued.status, 200);
    assert.equal(queued.data.cmd.setpoint, 27);
  });

  // Second session: old command must be gone.

  await withServer(filename, async (post) => {
    const result = await post("/api/server", {
      id: "Test1",
    });

    assert.equal(result.status, 200);

    const room = result.data.rooms.find((device) => device.id === "Test1");

    assert.ok(room);
    assert.equal(room.online, false);
    assert.equal(room.setpoint, 22);

    assert.deepEqual(result.data.cmd, {});

    const blocked = await post("/api/server", {
      id: "Test1",
      cmd: {
        setpoint: 28,
      },
    });

    assert.equal(blocked.status, 409);

    const telemetry = await post("/api/esp", legacy);

    assert.equal(telemetry.status, 200);

    assert.deepEqual(telemetry.data.cmd, {
      setpoint: 22,
      calibTemp: -5,
    });
  });
});
