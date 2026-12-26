const { DatabaseSync } = require("node:sqlite");

const SCHEMA_VERSION = 3;

function migrateDatabase(db) {
  db.exec("BEGIN IMMEDIATE");

  try {
    const { user_version: version } = db.prepare("PRAGMA user_version").get();

    if (version > SCHEMA_VERSION) {
      throw new Error("Unsupported database schema version");
    }

    if (version === 0) {
      db.exec(`
        CREATE TABLE devices (
          id TEXT PRIMARY KEY NOT NULL,
          first_seen INTEGER NOT NULL,
          last_seen INTEGER NOT NULL,
          current_json TEXT NOT NULL
            CHECK(json_valid(current_json))
        ) STRICT;

        CREATE TABLE telemetry_history (
          id INTEGER PRIMARY KEY,
          device_id TEXT NOT NULL,
          sampled_at INTEGER NOT NULL,
          minute_bucket INTEGER NOT NULL,

          temp REAL,
          raw_temp REAL,
          humidity REAL,

          setpoint REAL NOT NULL,
          calibration REAL NOT NULL,
          hysteresis REAL NOT NULL,

          relay INTEGER NOT NULL
            CHECK(relay IN (0, 1)),

          sensor_valid INTEGER
            CHECK(sensor_valid IN (0, 1)),

          FOREIGN KEY(device_id)
            REFERENCES devices(id),

          UNIQUE(device_id, minute_bucket)
        ) STRICT;

        CREATE INDEX idx_telemetry_device_time
          ON telemetry_history(device_id, sampled_at);

        PRAGMA user_version = 1;
      `);
    }

    // =================================================
    // SCHEMA MIGRATION V2 - COMMAND HISTORY
    // =================================================

    if (version < 2) {
      db.exec(`
        CREATE TABLE commands (
          command_id TEXT PRIMARY KEY NOT NULL,
          device_id TEXT NOT NULL,

          values_json TEXT NOT NULL
            CHECK(json_valid(values_json)),

          expected_boot_id TEXT NOT NULL,

          expected_revision INTEGER NOT NULL
            CHECK(expected_revision BETWEEN 0 AND 4294967295),

          status TEXT NOT NULL CHECK(
            status IN (
              'pending',
              'sent',
              'applied',
              'rejected',
              'cancelled',
              'expired',
              'unconfirmed'
            )
          ),

          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,

          sent_at INTEGER,
          completed_at INTEGER,

          attempts INTEGER NOT NULL DEFAULT 0
            CHECK(attempts >= 0),

          settings_persisted INTEGER
            CHECK(settings_persisted IN (0, 1)),

          reason TEXT,

          FOREIGN KEY(device_id)
            REFERENCES devices(id)
        ) STRICT;

        CREATE TABLE command_events (
          event_id INTEGER PRIMARY KEY,

          command_id TEXT NOT NULL,
          event_type TEXT NOT NULL,

          status TEXT NOT NULL CHECK(
            status IN (
              'pending',
              'sent',
              'applied',
              'rejected',
              'cancelled',
              'expired',
              'unconfirmed'
            )
          ),

          occurred_at INTEGER NOT NULL,

          attempts INTEGER NOT NULL
            CHECK(attempts >= 0),

          settings_persisted INTEGER
            CHECK(settings_persisted IN (0, 1)),

          reason TEXT,

          FOREIGN KEY(command_id)
            REFERENCES commands(command_id)
        ) STRICT;

        CREATE INDEX idx_commands_device_time
          ON commands(device_id, created_at);

        CREATE INDEX idx_command_events_command
          ON command_events(command_id, event_id);

        PRAGMA user_version = 2;
      `);
    }

    // =================================================
    // SCHEMA MIGRATION V3 - DAILY STATISTICS
    // =================================================

    if (version < 3) {
      db.exec(`
        CREATE TABLE telemetry_daily (
          device_id TEXT NOT NULL,

          day_start INTEGER NOT NULL
            CHECK(
              day_start >= 0
              AND day_start % 86400000 = 0
            ),

          sample_count INTEGER NOT NULL
            CHECK(sample_count > 0),

          temp_count INTEGER NOT NULL
            CHECK(
              temp_count >= 0
              AND temp_count <= sample_count
            ),

          temp_min REAL,
          temp_max REAL,
          temp_sum REAL NOT NULL,

          humidity_count INTEGER NOT NULL
            CHECK(
              humidity_count >= 0
              AND humidity_count <= sample_count
            ),

          humidity_min REAL,
          humidity_max REAL,
          humidity_sum REAL NOT NULL,

          PRIMARY KEY(device_id, day_start),

          FOREIGN KEY(device_id)
            REFERENCES devices(id)

        ) STRICT;

        PRAGMA user_version = 3;
      `);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function openDatabase(filename) {
  const db = new DatabaseSync(filename);

  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 1000");

    if (filename !== ":memory:") {
      db.exec("PRAGMA journal_mode = WAL");
    }

    migrateDatabase(db);

    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = {
  openDatabase,
  SCHEMA_VERSION,
};
