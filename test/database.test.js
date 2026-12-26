const { test } = require("node:test");
const assert = require("node:assert/strict");

const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { openDatabase, SCHEMA_VERSION } = require("../src/database/database");

const TIMESTAMP = 1800000000000;

// =====================================================
// TEST HELPERS
// =====================================================

function createTestDatabase(t) {
  const db = openDatabase(":memory:");

  t.after(() => db.close());

  return db;
}

function temporaryDatabaseFile(t) {
  const directory = mkdtempSync(join(tmpdir(), "thermostat-test-"));

  t.after(() => {
    rmSync(directory, {
      recursive: true,
      force: true,
    });
  });

  return join(directory, "test.db");
}

function insertDevice(db, id = "Test1") {
  db.prepare(
    `
    INSERT INTO devices (
      id,
      first_seen,
      last_seen,
      current_json
    )
    VALUES (?, ?, ?, ?)
  `,
  ).run(
    id,
    TIMESTAMP,
    TIMESTAMP,
    JSON.stringify({
      id,
      temp: 21.5,
    }),
  );
}

function insertTelemetry(db, id = "Test1", temp = 21.5, relay = 0) {
  db.prepare(
    `
    INSERT INTO telemetry_history (
      device_id,
      sampled_at,
      minute_bucket,
      temp,
      raw_temp,
      humidity,
      setpoint,
      calibration,
      hysteresis,
      relay,
      sensor_valid
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  ).run(
    id,
    TIMESTAMP,
    TIMESTAMP,
    temp,
    temp,
    temp === null ? null : 60,
    22,
    0,
    0.5,
    relay,
    temp === null ? 0 : 1,
  );
}

// =====================================================
// DATABASE INITIALIZATION
// =====================================================

test("Database schema is initialized correctly", (t) => {
  const db = createTestDatabase(t);

  const tables = db
    .prepare(
      `
    SELECT name
    FROM sqlite_master
    WHERE type = 'table'
    ORDER BY name
  `,
    )
    .all();

  assert.deepEqual(
    tables.map((table) => table.name),
    [
      "command_events",
      "commands",
      "devices",
      "telemetry_daily",
      "telemetry_history",
    ],
  );

  const version = db.prepare("PRAGMA user_version").get();

  assert.equal(version.user_version, SCHEMA_VERSION);
});

// =====================================================
// PERSISTENCE
// =====================================================

test("Database preserves data after reopening", (t) => {
  const filename = temporaryDatabaseFile(t);

  const firstDb = openDatabase(filename);

  try {
    insertDevice(firstDb);
    insertTelemetry(firstDb);
  } finally {
    firstDb.close();
  }

  const secondDb = openDatabase(filename);

  try {
    const device = secondDb
      .prepare(
        `
      SELECT * FROM devices WHERE id = ?
    `,
      )
      .get("Test1");

    assert.equal(device.id, "Test1");

    const telemetry = secondDb
      .prepare(
        `
      SELECT * FROM telemetry_history
      WHERE device_id = ?
    `,
      )
      .get("Test1");

    assert.equal(telemetry.temp, 21.5);
    assert.equal(telemetry.setpoint, 22);

    const version = secondDb.prepare("PRAGMA user_version").get();

    assert.equal(version.user_version, SCHEMA_VERSION);
  } finally {
    secondDb.close();
  }
});

// =====================================================
// REFERENTIAL INTEGRITY
// =====================================================

test("Telemetry requires an existing device", (t) => {
  const db = createTestDatabase(t);

  assert.throws(
    () => insertTelemetry(db, "UnknownDevice"),
    /FOREIGN KEY constraint failed/i,
  );
});

// =====================================================
// DUPLICATE PROTECTION
// =====================================================

test("Duplicate telemetry minute is rejected", (t) => {
  const db = createTestDatabase(t);

  insertDevice(db);
  insertTelemetry(db);

  assert.throws(() => insertTelemetry(db), /UNIQUE constraint failed/i);

  const result = db
    .prepare(
      `
    SELECT COUNT(*) AS count
    FROM telemetry_history
  `,
    )
    .get();

  assert.equal(result.count, 1);
});

// =====================================================
// SENSOR FAULT DATA
// =====================================================

test("Sensor fault telemetry accepts null values", (t) => {
  const db = createTestDatabase(t);

  insertDevice(db);
  insertTelemetry(db, "Test1", null);

  const telemetry = db
    .prepare(
      `
    SELECT * FROM telemetry_history
  `,
    )
    .get();

  assert.equal(telemetry.temp, null);
  assert.equal(telemetry.raw_temp, null);
  assert.equal(telemetry.humidity, null);
  assert.equal(telemetry.sensor_valid, 0);
});

// =====================================================
// DATA VALIDATION
// =====================================================

test("Invalid relay state is rejected", (t) => {
  const db = createTestDatabase(t);

  insertDevice(db);

  assert.throws(
    () => insertTelemetry(db, "Test1", 21.5, 2),
    /CHECK constraint failed/i,
  );
});

// =====================================================
// SCHEMA COMPATIBILITY
// =====================================================

test("Unsupported database schema is rejected", (t) => {
  const filename = temporaryDatabaseFile(t);

  const db = new DatabaseSync(filename);

  try {
    db.exec("PRAGMA user_version = 999");
  } finally {
    db.close();
  }

  assert.throws(
    () => openDatabase(filename),
    /Unsupported database schema version/,
  );
});

// =====================================================
// SCHEMA V1 -> V2 MIGRATION
// =====================================================

test("Schema v2 migration preserves existing device and telemetry data", (t) => {
  const filename = temporaryDatabaseFile(t);

  const oldDb = openDatabase(filename);

  try {
    insertDevice(oldDb);
    insertTelemetry(oldDb);

    // Reconstruct the v1 schema for testing.

    oldDb.exec(`
      DROP TABLE telemetry_daily;
        DROP TABLE command_events;
        DROP TABLE commands;
        PRAGMA user_version = 1;
      `);
  } finally {
    oldDb.close();
  }

  const migratedDb = openDatabase(filename);

  try {
    const version = migratedDb.prepare("PRAGMA user_version").get();

    assert.equal(version.user_version, SCHEMA_VERSION);

    const device = migratedDb
      .prepare(
        `
        SELECT * FROM devices
        WHERE id = 'Test1'
      `,
      )
      .get();

    assert.equal(device.id, "Test1");

    const telemetry = migratedDb
      .prepare(
        `
        SELECT * FROM telemetry_history
        WHERE device_id = 'Test1'
      `,
      )
      .get();

    assert.equal(telemetry.temp, 21.5);

    const commands = migratedDb
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM commands
      `,
      )
      .get();

    assert.equal(commands.count, 0);

    const events = migratedDb
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM command_events
      `,
      )
      .get();

    assert.equal(events.count, 0);
  } finally {
    migratedDb.close();
  }
});

// =====================================================
// MIGRATION ROLLBACK
// =====================================================

test("Failed migration rolls back schema changes", (t) => {
  const filename = temporaryDatabaseFile(t);

  const oldDb = openDatabase(filename);

  try {
    oldDb.exec(`
      DROP TABLE telemetry_daily;
        DROP TABLE command_events;
        DROP TABLE commands;

        CREATE TABLE command_events (
          invalid_column TEXT
        );

        PRAGMA user_version = 1;
      `);

    insertDevice(oldDb);
  } finally {
    oldDb.close();
  }

  // Migration fails because command_events
  // already exists.

  assert.throws(() => openDatabase(filename), /already exists/i);

  const checkDb = new DatabaseSync(filename);

  try {
    const version = checkDb.prepare("PRAGMA user_version").get();

    assert.equal(version.user_version, 1);

    const commands = checkDb
      .prepare(
        `
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
        AND name = 'commands'
      `,
      )
      .get();

    assert.equal(commands, undefined);

    const device = checkDb
      .prepare(
        `
        SELECT id FROM devices
        WHERE id = 'Test1'
      `,
      )
      .get();

    assert.equal(device.id, "Test1");
  } finally {
    checkDb.close();
  }
});

// =====================================================
// SCHEMA V2 -> V3 MIGRATION
// =====================================================

test("Schema v3 migration preserves telemetry and command history", (t) => {
  const filename = temporaryDatabaseFile(t);

  const oldDb = openDatabase(filename);

  try {
    insertDevice(oldDb);
    insertTelemetry(oldDb);

    oldDb.exec(`
        INSERT INTO commands (
          command_id,
          device_id,
          values_json,
          expected_boot_id,
          expected_revision,
          status,
          created_at,
          expires_at,
          attempts
        )
        VALUES (
          'command-v2',
          'Test1',
          '{"setpoint":25}',
          'boot-1',
          0,
          'pending',
          1000,
          61000,
          0
        );

        INSERT INTO command_events (
          command_id,
          event_type,
          status,
          occurred_at,
          attempts
        )
        VALUES (
          'command-v2',
          'queued',
          'pending',
          1000,
          0
        );

        DROP TABLE telemetry_daily;

        PRAGMA user_version = 2;
      `);
  } finally {
    oldDb.close();
  }

  const migratedDb = openDatabase(filename);

  try {
    const version = migratedDb.prepare("PRAGMA user_version").get();

    assert.equal(version.user_version, SCHEMA_VERSION);

    const telemetry = migratedDb
      .prepare(
        `
        SELECT temp FROM telemetry_history
        WHERE device_id = 'Test1'
      `,
      )
      .get();

    assert.equal(telemetry.temp, 21.5);

    const command = migratedDb
      .prepare(
        `
        SELECT status FROM commands
        WHERE command_id = 'command-v2'
      `,
      )
      .get();

    assert.equal(command.status, "pending");

    const event = migratedDb
      .prepare(
        `
        SELECT event_type FROM command_events
        WHERE command_id = 'command-v2'
      `,
      )
      .get();

    assert.equal(event.event_type, "queued");

    const daily = migratedDb
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM telemetry_daily
      `,
      )
      .get();

    assert.equal(daily.count, 0);
  } finally {
    migratedDb.close();
  }
});
