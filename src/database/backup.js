const { DatabaseSync, backup } = require("node:sqlite");

const {
  existsSync,
  statSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  chmodSync,
  linkSync,
} = require("node:fs");

const { resolve, dirname, join } = require("node:path");

const { SCHEMA_VERSION } = require("./database");

// =====================================================
// DATABASE VERIFICATION
// =====================================================

function verifyDatabase(filename) {
  const db = new DatabaseSync(filename, {
    readOnly: true,
  });

  try {
    const integrity = db.prepare("PRAGMA integrity_check").all();

    if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") {
      throw new Error("Database integrity check failed");
    }

    const foreignKeyErrors = db.prepare("PRAGMA foreign_key_check").all();

    if (foreignKeyErrors.length > 0) {
      throw new Error("Database foreign key check failed");
    }

    const version = db.prepare("PRAGMA user_version").get().user_version;

    if (version !== SCHEMA_VERSION) {
      throw new Error("Unsupported backup schema version");
    }

    return {
      integrity: "ok",
      schemaVersion: version,
    };
  } finally {
    db.close();
  }
}

// =====================================================
// CREATE BACKUP
// =====================================================

async function backupDatabase(sourcePath, destinationPath) {
  const source = resolve(sourcePath);
  const destination = resolve(destinationPath);

  if (!existsSync(source) || !statSync(source).isFile()) {
    throw new Error("Source database does not exist");
  }

  if (existsSync(destination)) {
    throw new Error("Backup destination already exists");
  }

  mkdirSync(dirname(destination), {
    recursive: true,
  });

  const temporaryDirectory = mkdtempSync(
    join(dirname(destination), ".backup-"),
  );

  const temporaryFile = join(temporaryDirectory, "backup.db");

  try {
    const db = new DatabaseSync(source, {
      readOnly: true,
    });

    try {
      await backup(db, temporaryFile);
    } finally {
      db.close();
    }

    // Verify before publishing the backup.

    const verification = verifyDatabase(temporaryFile);

    chmodSync(temporaryFile, 0o600);

    // Publish without overwriting an existing file.

    linkSync(temporaryFile, destination);

    return {
      path: destination,
      sizeBytes: statSync(destination).size,
      ...verification,
    };
  } finally {
    rmSync(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
}

module.exports = {
  backupDatabase,
  verifyDatabase,
};
