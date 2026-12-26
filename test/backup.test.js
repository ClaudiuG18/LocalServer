const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const {
  mkdtempSync,
  rmSync,
  existsSync,
  writeFileSync,
  readFileSync,
} = require("node:fs");

const { tmpdir } = require("node:os");
const { join } = require("node:path");

const { DatabaseSync } = require("node:sqlite");

const { openDatabase } = require("../src/database/database");

const { backupDatabase, verifyDatabase } = require("../src/database/backup");

const { DeviceRepository } = require("../src/repositories/device.repository");

// =====================================================
// HELPERS
// =====================================================

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), "thermostat-backup-"));

  const source = join(directory, "source.db");
  const destination = join(directory, "backup.db");

  const db = openDatabase(source);

  const devices = new DeviceRepository(db);

  devices.upsert({
    id: "Test1",
    temp: 21.5,
    lastUpdate: 1000,
  });

  t.after(() => {
    db.close();

    rmSync(directory, {
      recursive: true,
      force: true,
    });
  });

  return {
    db,
    devices,
    directory,
    source,
    destination,
  };
}

// =====================================================
// SUCCESSFUL BACKUP
// =====================================================

test("Backup preserves data while source database is open", async (t) => {
  const { source, destination } = setup(t);

  const result = await backupDatabase(source, destination);

  assert.equal(result.integrity, "ok");
  assert.equal(result.schemaVersion, 2);
  assert.ok(result.sizeBytes > 0);
  assert.ok(existsSync(destination));

  const restored = new DatabaseSync(destination, { readOnly: true });

  try {
    const repository = new DeviceRepository(restored);

    assert.equal(repository.findById("Test1").temp, 21.5);
  } finally {
    restored.close();
  }
});

// =====================================================
// INDEPENDENT SNAPSHOT
// =====================================================

test("Backup remains independent of later source changes", async (t) => {
  const { devices, source, destination } = setup(t);

  await backupDatabase(source, destination);

  devices.upsert({
    id: "Test1",
    temp: 25,
    lastUpdate: 2000,
  });

  const restored = new DatabaseSync(destination, { readOnly: true });

  try {
    const repository = new DeviceRepository(restored);

    assert.equal(repository.findById("Test1").temp, 21.5);

    assert.equal(devices.findById("Test1").temp, 25);
  } finally {
    restored.close();
  }
});

// =====================================================
// OVERWRITE PROTECTION
// =====================================================

test("Backup refuses to overwrite an existing destination", async (t) => {
  const { source, destination } = setup(t);

  writeFileSync(destination, "existing data");

  await assert.rejects(
    () => backupDatabase(source, destination),
    /Backup destination already exists/,
  );

  assert.equal(readFileSync(destination, "utf8"), "existing data");
});

// =====================================================
// MISSING SOURCE
// =====================================================

test("Backup rejects a missing source database", async (t) => {
  const { directory, destination } = setup(t);

  const missing = join(directory, "missing.db");

  await assert.rejects(
    () => backupDatabase(missing, destination),
    /Source database does not exist/,
  );

  assert.equal(existsSync(missing), false);
  assert.equal(existsSync(destination), false);
});

// =====================================================
// INCOMPATIBLE SCHEMA
// =====================================================

test("Backup rejects an unsupported schema version", async (t) => {
  const { db, source, destination } = setup(t);

  db.exec("PRAGMA user_version = 999");

  await assert.rejects(
    () => backupDatabase(source, destination),
    /Unsupported backup schema version/,
  );

  assert.equal(existsSync(destination), false);
});

// =====================================================
// BACKUP VERIFICATION
// =====================================================

test("Database verification detects foreign key violations", (t) => {
  const { db, source } = setup(t);

  db.exec("PRAGMA foreign_keys = OFF");

  db.exec(`
      INSERT INTO telemetry_history (
        device_id,
        sampled_at,
        minute_bucket,
        setpoint,
        calibration,
        hysteresis,
        relay
      )
      VALUES (
        'UnknownDevice',
        1000,
        0,
        22,
        0,
        0.5,
        0
      );
    `);

  assert.throws(
    () => verifyDatabase(source),
    /Database foreign key check failed/,
  );
});

// =====================================================
// BACKUP CLI
// =====================================================

test("Backup CLI creates a verified backup", (t) => {
  const { source, destination } = setup(t);

  const result = spawnSync(
    process.execPath,
    [join(__dirname, "../scripts/database-backup.js"), source, destination],
    {
      encoding: "utf8",
      timeout: 15000,
    },
  );

  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(destination));

  assert.equal(verifyDatabase(destination).integrity, "ok");
});

// =====================================================
// RESTORE CLI
// =====================================================

test("Restore CLI creates a new database without overwriting existing files", async (t) => {
  const { directory, source, destination } = setup(t);

  await backupDatabase(source, destination);

  const restoredPath = join(directory, "restored.db");

  const args = [
    join(__dirname, "../scripts/database-restore.js"),
    destination,
    restoredPath,
  ];

  const result = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 15000,
  });

  assert.equal(result.status, 0, result.stderr);

  const restored = new DatabaseSync(restoredPath, { readOnly: true });

  try {
    const repository = new DeviceRepository(restored);

    assert.equal(repository.findById("Test1").temp, 21.5);
  } finally {
    restored.close();
  }

  // Existing restored database must not
  // be overwritten by a second restore.

  const repeated = spawnSync(process.execPath, args, {
    encoding: "utf8",
    timeout: 15000,
  });

  assert.equal(repeated.status, 1);

  assert.match(repeated.stderr, /Backup destination already exists/);
});
