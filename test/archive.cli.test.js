const { test } = require("node:test");
const assert = require("node:assert/strict");

const { mkdtempSync, rmSync, existsSync, writeFileSync } = require("node:fs");

const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");

const { openDatabase, SCHEMA_VERSION } = require("../src/database/database");

const { DeviceRepository } = require("../src/repositories/device.repository");

const {
  TelemetryRepository,
} = require("../src/repositories/telemetry.repository");

const {
  DAY_MS,
  calculateCutoff,
} = require("../src/services/retention.service");

const {
  getDailyStatistics,
} = require("../src/services/telemetry-archive.service");

const SCRIPT = join(__dirname, "..", "scripts", "database-archive.js");

// =====================================================
// HELPERS
// =====================================================

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), "thermostat-archive-"));

  t.after(() => {
    rmSync(directory, {
      recursive: true,
      force: true,
    });
  });

  const source = join(directory, "thermostat.db");

  const now = Date.now();
  const cutoff = calculateCutoff(now, 730);
  const oldDay = cutoff - 2 * DAY_MS;

  const db = openDatabase(source);

  try {
    const devices = new DeviceRepository(db);
    const telemetry = new TelemetryRepository(db);

    function insertSample(timestamp, temp) {
      const device = {
        id: "Test1",
        temp,
        rawTemp: temp,
        hum: 60,
        setpoint: 22,
        calibTemp: 0,
        hyst: 0.5,
        relay: 0,
        sensorValid: true,
        lastUpdate: timestamp,
      };

      devices.upsert(device);
      telemetry.record(device);
    }

    insertSample(oldDay, 20);
    insertSample(oldDay + 60000, 22);
    insertSample(now, 25);
  } finally {
    db.close();
  }

  return {
    directory,
    source,
    oldDay,
    cutoff,
  };
}

function runArchive(args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    timeout: 15000,
    env: {
      ...process.env,
      ...env,
    },
  });
}

function readCounts(source) {
  const db = new DatabaseSync(source, {
    readOnly: true,
  });

  try {
    return {
      raw: db
        .prepare(
          `
        SELECT COUNT(*) AS count
        FROM telemetry_history
      `,
        )
        .get().count,

      daily: db
        .prepare(
          `
        SELECT COUNT(*) AS count
        FROM telemetry_daily
      `,
        )
        .get().count,
    };
  } finally {
    db.close();
  }
}

// =====================================================
// TC-ARCHIVE-CLI-01
// =====================================================

test("Archive CLI dry-run does not modify database", (t) => {
  const { directory, source } = setup(t);

  const result = runArchive([source]);

  assert.equal(result.status, 0, result.stderr);

  const report = JSON.parse(result.stdout);

  assert.equal(report.dryRun, true);
  assert.equal(report.retentionDays, 730);
  assert.equal(report.totalSamples, 3);
  assert.equal(report.eligibleSamples, 2);
  assert.equal(report.retainedSamples, 1);

  assert.deepEqual(readCounts(source), {
    raw: 3,
    daily: 0,
  });

  assert.equal(existsSync(join(directory, "backups")), false);
});

// =====================================================
// TC-ARCHIVE-CLI-02
// =====================================================

test("Archive CLI creates backup and archives safely", (t) => {
  const { source, oldDay, cutoff } = setup(t);

  const result = runArchive([source, "--apply"]);

  assert.equal(result.status, 0, result.stderr);

  const report = JSON.parse(result.stdout);

  assert.equal(report.dryRun, false);
  assert.equal(report.archivedSamples, 2);
  assert.equal(report.dailyGroups, 1);

  assert.ok(report.backup);
  assert.equal(report.backup.integrity, "ok");
  assert.equal(report.backup.schemaVersion, SCHEMA_VERSION);

  assert.ok(existsSync(report.backup.path));

  // Backup must contain original data.

  assert.deepEqual(readCounts(report.backup.path), {
    raw: 3,
    daily: 0,
  });

  // Source must contain archived statistics
  // and one recent raw sample.

  assert.deepEqual(readCounts(source), {
    raw: 1,
    daily: 1,
  });

  const db = new DatabaseSync(source, {
    readOnly: true,
  });

  try {
    const [day] = getDailyStatistics(db, "Test1", oldDay, cutoff);

    assert.equal(day.sampleCount, 2);
    assert.equal(day.tempCount, 2);
    assert.equal(day.tempMin, 20);
    assert.equal(day.tempMax, 22);
    assert.equal(day.tempAvg, 21);

    const remaining = db
      .prepare(
        `
      SELECT temp
      FROM telemetry_history
    `,
      )
      .get();

    assert.equal(remaining.temp, 25);
  } finally {
    db.close();
  }

  // Repeated archiving must not duplicate data.

  const repeated = runArchive([source, "--apply"]);

  assert.equal(repeated.status, 0, repeated.stderr);

  const repeatedReport = JSON.parse(repeated.stdout);

  assert.equal(repeatedReport.archivedSamples, 0);

  assert.equal(repeatedReport.backup, null);

  assert.deepEqual(readCounts(source), {
    raw: 1,
    daily: 1,
  });
});

// =====================================================
// TC-ARCHIVE-CLI-03
// =====================================================

test("Archive CLI prevents data loss when backup fails", (t) => {
  const { source, directory } = setup(t);

  // A file prevents creation of the backup directory.

  writeFileSync(join(directory, "backups"), "Simulated backup failure");

  const result = runArchive([source, "--apply"]);

  assert.equal(result.status, 1);

  assert.match(result.stderr, /Archive failed/);

  assert.deepEqual(readCounts(source), {
    raw: 3,
    daily: 0,
  });
});

// =====================================================
// TC-ARCHIVE-CLI-04
// =====================================================

test("Archive CLI apply requires explicit database path", (t) => {
  const { source } = setup(t);

  const result = runArchive(["--apply"], {
    DB_PATH: source,
  });

  assert.equal(result.status, 1);

  assert.match(result.stderr, /Apply mode requires an explicit database path/);

  assert.deepEqual(readCounts(source), {
    raw: 3,
    daily: 0,
  });
});
