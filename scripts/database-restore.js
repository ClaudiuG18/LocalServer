const { resolve } = require("node:path");

const { backupDatabase } = require("../src/database/backup");

async function main() {
  const args = process.argv.slice(2);

  if (args.length !== 2) {
    throw new Error("Usage: database-restore.js <backup> <destination>");
  }

  const source = resolve(args[0]);
  const destination = resolve(args[1]);

  console.log("Restoring database...");
  console.log(`Backup: ${source}`);
  console.log(`Destination: ${destination}`);

  const result = await backupDatabase(source, destination);

  console.log("Database restored successfully.");

  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error("Restore failed:", error.message);
  process.exitCode = 1;
});
