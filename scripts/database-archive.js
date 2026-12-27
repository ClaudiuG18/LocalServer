const { DatabaseSync } = require("node:sqlite");

const { existsSync, statSync } = require("node:fs");

const { resolve, dirname, join } = require("node:path");

const { randomUUID } = require("node:crypto");

const { SCHEMA_VERSION } = require("../src/database/database");

const { backupDatabase } = require("../src/database/backup");

const {
  getRetentionReport,
  DEFAULT_RETENTION_DAYS,
} = require("../src/services/retention.service");

const {
  archiveExpiredTelemetry,
} = require("../src/services/telemetry-archive.service");

// =====================================================
// CLI ARGUMENTS
// =====================================================

function parseArguments() {
  const args = process.argv.slice(2);

  const apply = args.includes("--apply");

  const paths = args.filter((arg) => arg !== "--apply");

  if (paths.length > 1 || paths.some((arg) => arg.startsWith("--"))) {
    throw new Error("Usage: database-archive.js [database] [--apply]");
  }

  if (apply && paths.length !== 1) {
    throw new Error("Apply mode requires an explicit database path");
  }

  const source = resolve(
    paths[0] ||
      process.env.DB_PATH ||
      join(__dirname, "..", "data", "thermostat.db"),
  );

  return { source, apply };
}

// =====================================================
// DATABASE CHECK
// =====================================================

function checkSchema(db) {
  const version = db.prepare("PRAGMA user_version").get().user_version;

  if (version !== SCHEMA_VERSION) {
    throw new Error("Database schema version is incompatible");
  }
}

// =====================================================
// MAIN
// =====================================================

async function main() {
  const { source, apply } = parseArguments();

  if (!existsSync(source) || !statSync(source).isFile()) {
    throw new Error("Source database does not exist");
  }

  const now = Date.now();

  const db = new DatabaseSync(source, {
    readOnly: !apply,
  });

  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = 1000");

    checkSchema(db);

    // ===============================================
    // DRY RUN
    // ===============================================

    if (!apply) {
      const report = getRetentionReport(db, now);

      console.log(JSON.stringify(report, null, 2));

      return;
    }

    // ===============================================
    // APPLY MODE
    // ===============================================

    db.exec("BEGIN IMMEDIATE");

    try {
      const report = getRetentionReport(db, now);

      if (report.eligibleSamples === 0) {
        db.exec("COMMIT");

        console.log(
          JSON.stringify(
            {
              archivedSamples: 0,
              backup: null,
              dryRun: false,
            },
            null,
            2,
          ),
        );

        return;
      }

      // Create a verified backup while writes
      // from other connections are blocked.

      const backupPath = join(
        dirname(source),
        "backups",
        `pre-archive-${now}-${randomUUID()}.db`,
      );

      const backup = await backupDatabase(source, backupPath);

      // Archive inside the existing transaction.

      const result = archiveExpiredTelemetry(db, {
        now,
        retentionDays: DEFAULT_RETENTION_DAYS,
      });

      db.exec("COMMIT");

      console.log(
        JSON.stringify(
          {
            ...result,
            backup,
            dryRun: false,
          },
          null,
          2,
        ),
      );
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error("Archive failed:", error.message);
  process.exitCode = 1;
});
