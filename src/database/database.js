const { DatabaseSync } = require("node:sqlite");

const SCHEMA_VERSION = 1;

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
