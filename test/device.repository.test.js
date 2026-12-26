const { test } = require("node:test");
const assert = require("node:assert/strict");

const { openDatabase } = require("../src/database/database");

const { DeviceRepository } = require("../src/repositories/device.repository");

// =====================================================
// TEST HELPERS
// =====================================================

function createRepository(t) {
  const db = openDatabase(":memory:");

  t.after(() => db.close());

  return {
    db,
    repository: new DeviceRepository(db),
  };
}

function createDevice(overrides = {}) {
  return {
    id: "Test1",

    temp: 21.5,
    rawTemp: 26.5,
    hum: 60,

    setpoint: 22,
    calibTemp: -5,
    hyst: 0.5,

    relay: 1,

    firmwareVersion: "0.1.0-dev",
    gitCommit: "455efbd0aaca",
    gitDirty: false,

    sensorStatus: "ok",
    sensorValid: true,

    settingsPersisted: true,
    storageStatus: "saved",

    protocolVersion: 2,
    bootId: "test-boot-id",
    settingsRevision: 0,

    lastUpdate: 1800000000000,

    ...overrides,
  };
}

// =====================================================
// INSERT
// =====================================================

test("Repository inserts a new device", (t) => {
  const { repository } = createRepository(t);

  const device = createDevice();

  repository.upsert(device);

  assert.deepEqual(repository.findById("Test1"), device);

  assert.equal(repository.count(), 1);
});

// =====================================================
// UPDATE
// =====================================================

test("Repository updates an existing device", (t) => {
  const { repository } = createRepository(t);

  repository.upsert(createDevice());

  const updated = createDevice({
    temp: 23,
    setpoint: 24,
    settingsRevision: 1,
    lastUpdate: 1800000010000,
  });

  repository.upsert(updated);

  assert.deepEqual(repository.findById("Test1"), updated);

  assert.equal(repository.count(), 1);
});

// =====================================================
// FIRST SEEN
// =====================================================

test("Repository preserves first registration time", (t) => {
  const { db, repository } = createRepository(t);

  repository.upsert(
    createDevice({
      lastUpdate: 1000,
    }),
  );

  repository.upsert(
    createDevice({
      lastUpdate: 2000,
    }),
  );

  const row = db
    .prepare(
      `
    SELECT first_seen, last_seen
    FROM devices
    WHERE id = ?
  `,
    )
    .get("Test1");

  assert.equal(row.first_seen, 1000);
  assert.equal(row.last_seen, 2000);
});

// =====================================================
// MULTIPLE DEVICES
// =====================================================

test("Repository stores multiple independent devices", (t) => {
  const { repository } = createRepository(t);

  repository.upsert(
    createDevice({
      id: "Living",
    }),
  );

  repository.upsert(
    createDevice({
      id: "Coridor",
    }),
  );

  assert.equal(repository.count(), 2);

  const ids = repository
    .findAll()
    .map((device) => device.id)
    .sort();

  assert.deepEqual(ids, ["Coridor", "Living"]);
});

// =====================================================
// UNKNOWN DEVICE
// =====================================================

test("Repository returns null for an unknown device", (t) => {
  const { repository } = createRepository(t);

  assert.equal(repository.findById("Unknown"), null);

  assert.equal(repository.count(), 0);

  assert.deepEqual(repository.findAll(), []);
});

// =====================================================
// DIAGNOSTIC VALUES
// =====================================================

test("Repository preserves null and false values", (t) => {
  const { repository } = createRepository(t);

  const device = createDevice({
    temp: null,
    rawTemp: null,
    hum: null,
    relay: 0,
    sensorValid: false,
    settingsPersisted: false,
    gitDirty: false,
  });

  repository.upsert(device);

  assert.deepEqual(repository.findById("Test1"), device);
});

// =====================================================
// INVALID DATA
// =====================================================

test("Repository rejects invalid device metadata", (t) => {
  const { repository } = createRepository(t);

  assert.throws(
    () =>
      repository.upsert(
        createDevice({
          id: "",
        }),
      ),
    /Invalid device ID/,
  );

  assert.throws(
    () =>
      repository.upsert(
        createDevice({
          lastUpdate: -1,
        }),
      ),
    /Invalid device timestamp/,
  );

  assert.throws(
    () =>
      repository.upsert(
        createDevice({
          lastUpdate: null,
        }),
      ),
    /Invalid device timestamp/,
  );

  assert.equal(repository.count(), 0);
});
