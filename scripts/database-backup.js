const { join, resolve, dirname } = require("node:path");

const { backupDatabase } = require("../src/database/backup");

async function main() {
  const args = process.argv.slice(2);

  if (args.length > 2) {
    throw new Error("Usage: database-backup.js [source] [destination]");
  }

  const source = resolve(
    args[0] ||
      process.env.DB_PATH ||
      join(__dirname, "..", "data", "thermostat.db"),
  );

  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

  const destination = resolve(
    args[1] || join(dirname(source), "backups", `thermostat-${timestamp}.db`),
  );

  console.log("Creating database backup...");
  console.log(`Source: ${source}`);

  const result = await backupDatabase(source, destination);

  console.log("Backup completed successfully.");

  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error("Backup failed:", error.message);
  process.exitCode = 1;
});
