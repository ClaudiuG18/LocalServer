const express = require("express");
const cors = require("cors");
const { createApiAuth, resolveListenHost } = require("./src/security/api-auth");
const { CommandRepository } = require("./src/repositories/command.repository");

const { mkdirSync } = require("node:fs");
const { join, resolve, dirname } = require("node:path");
const {
  validateCommandHistoryQuery,
  validateCommandId,
} = require("./src/validation/command-history.validation");
const {
  validateControlCommand,
} = require("./src/validation/thermostat.validation");

const { validateTelemetry } = require("./src/validation/telemetry.validation");
const { validateHistoryQuery } = require("./src/validation/history.validation");

const { withDeviceStatus } = require("./src/services/device.service");

const { CommandManager } = require("./src/services/command.service");
const { LegacyCommandManager } = require("./src/services/legacy-command.service");

const { openDatabase } = require("./src/database/database");

const { DeviceRepository } = require("./src/repositories/device.repository");
const {
  TelemetryRepository,
} = require("./src/repositories/telemetry.repository");
const {
  validateDailyHistoryQuery,
} = require("./src/validation/daily-history.validation");

const {
  getCombinedDailyStatistics,
} = require("./src/services/daily-statistics.service");
// =====================================================
// APPLICATION FACTORY
// =====================================================

function createApp(db, { clock = Date.now, auth = createApiAuth({}) } = {}) {
  const app = express();

  const deviceRepository = new DeviceRepository(db);
  const telemetryRepository = new TelemetryRepository(db);

  const commandRepository = new CommandRepository(db);

  const recoveredCommands = commandRepository.recoverInterrupted(clock());

  if (recoveredCommands > 0) {
    console.log(`Recovered interrupted commands: ${recoveredCommands}`);
  }

  const commandManager = new CommandManager({
    clock,

    onTransition(command, eventType, occurredAt) {
      try {
        commandRepository.record(command, eventType, occurredAt);
      } catch (cause) {
        const error = new Error("Command storage unavailable", { cause });

        error.code = "COMMAND_STORAGE_UNAVAILABLE";

        throw error;
      }
    },
  });

  const legacyCommands = new LegacyCommandManager({ clock });

  // Devices must report fresh telemetry after
  // every backend restart.

  const seenSinceStartup = new Set();

  app.use(cors());
  app.use(express.json());

  // ===================================================
  // DEVICE STATUS
  // ===================================================

  function getCurrentDeviceStatus(device, now = clock()) {
    const status = withDeviceStatus(device, now);

    return {
      ...status,
      online: seenSinceStartup.has(device.id) && status.online,
    };
  }

  // ===================================================
  // ATOMIC TELEMETRY STORAGE
  // ===================================================

  function storeTelemetry(telemetry) {
    const device = {
      ...telemetry,
      lastUpdate: clock(),
    };

    db.exec("BEGIN IMMEDIATE");

    try {
      const previous = deviceRepository.findById(device.id);

      deviceRepository.upsert(device);

      telemetryRepository.record(device);

      db.exec("COMMIT");

      return previous;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  // ===================================================
  // SERVER STATUS
  // ===================================================

  app.get("/api", (req, res) => {
    res.json({
      app: "merge",
    });
  });

  // ===================================================
  // ESP -> SERVER
  // ===================================================

  app.post("/api/esp", auth.requireDevice, (req, res) => {
    const result = validateTelemetry(req.body);

    if (!result.ok) {
      return res.status(400).json({
        ok: false,
        error: result.error,
      });
    }

    const telemetry = result.value;

    const { id, setpoint, calibTemp } = telemetry;

    // =================================================
    // PERSIST DEVICE STATE
    // =================================================
    let previous;

    try {
      previous = storeTelemetry(telemetry);
    } catch (error) {
      console.error("Device storage failed:", error);

      return res.status(503).json({
        ok: false,
        error: "Device storage unavailable",
      });
    }

    seenSinceStartup.add(id);

    if (!previous) {
      console.log(`Device registered: ${id}`);
    } else if (previous.sensorStatus !== telemetry.sensorStatus) {
      console.log(`${id}: Sensor status changed to ${telemetry.sensorStatus}`);
    }

    // =================================================
    // PROTOCOL VERSION 2
    // =================================================

    if (telemetry.protocolVersion === 2) {
      legacyCommands.clear(id);

      if (req.body.ack) {
        commandManager.acknowledge(telemetry, req.body.ack);
      }

      const command = commandManager.nextForDevice(telemetry);

      return res.json({
        ok: true,
        protocolVersion: 2,
        command,
      });
    }

    // =================================================
    // LEGACY PROTOCOL
    // =================================================

    const espCmd = legacyCommands.take(telemetry, previous);

    const commandSetpoint = espCmd.setpoint ?? setpoint;

    const commandCalibTemp = espCmd.calibTemp ?? calibTemp;

    if (Object.keys(espCmd).length > 0) {
      console.log(`Legacy command included in response for ${id}`);
    }

    res.json({
      ok: true,

      cmd: {
        setpoint: commandSetpoint,
        calibTemp: commandCalibTemp,
      },
    });
  });

  // ===================================================
  // WEBSITE -> SERVER
  // ===================================================

  // All remaining API routes are restricted to the operator.
  app.use("/api", auth.requireOperator);

  app.post("/api/server", (req, res) => {
    const { id, cmd: incomingCmd } = req.body || {};

    const isEmptyCommand =
      incomingCmd !== null &&
      typeof incomingCmd === "object" &&
      !Array.isArray(incomingCmd) &&
      Object.keys(incomingCmd).length === 0;

    const hasCommand =
      incomingCmd !== undefined && incomingCmd !== null && !isEmptyCommand;

    // =================================================
    // VALIDATE AND QUEUE COMMAND
    // =================================================

    if (hasCommand) {
      if (typeof id !== "string" || id.trim().length === 0 || id.length > 64) {
        return res.status(400).json({
          ok: false,
          error: "Invalid device ID",
        });
      }

      const result = validateControlCommand(incomingCmd);

      if (!result.ok) {
        return res.status(400).json({
          ok: false,
          error: result.error,
        });
      }

      const device = deviceRepository.findById(id);

      if (!device) {
        return res.status(404).json({
          ok: false,
          error: "Device not found",
        });
      }

      if (!getCurrentDeviceStatus(device).online) {
        return res.status(409).json({
          ok: false,
          error: "Device offline",
        });
      }

      if (device.protocolVersion === 2) {
        const queued = commandManager.queue(device, result.value);

        if (!queued.ok) {
          return res.status(409).json({
            ok: false,
            error: queued.error,
          });
        }

        console.log(`Command queued for ${id}:`, queued.command.commandId);
      } else {
        legacyCommands.queue(device, result.value);
      }
    }

    // =================================================
    // DEVICE STATUS
    // =================================================

    const now = clock();

    const rooms = deviceRepository.findAll().map((device) => ({
      ...getCurrentDeviceStatus(device, now),

      commandStatus:
        device.protocolVersion === 2
          ? commandManager.getStatus(device.id)
          : null,
    }));

    // =================================================
    // COMMAND STATUS
    // =================================================

    const requestedId = typeof id === "string" ? id : null;

    const device = requestedId ? deviceRepository.findById(requestedId) : null;

    const commandStatus =
      device?.protocolVersion === 2
        ? commandManager.getStatus(requestedId)
        : null;

    const activeCommand =
      commandStatus &&
      (commandStatus.status === "pending" || commandStatus.status === "sent");

    const cmd =
      device?.protocolVersion === 2
        ? activeCommand
          ? commandStatus.values
          : {}
        : requestedId
          ? legacyCommands.getValues(requestedId)
          : {};

    res.json({
      rooms,
      cmd,
      commandStatus,
    });
  });

  // ===================================================
  // HISTORICAL TELEMETRY
  // ===================================================

  app.get("/api/history", (req, res) => {
    const result = validateHistoryQuery(req.query);

    if (!result.ok) {
      return res.status(400).json({
        ok: false,
        error: result.error,
      });
    }

    const { deviceId, from, to, limit } = result.value;

    try {
      const device = deviceRepository.findById(deviceId);

      if (!device) {
        return res.status(404).json({
          ok: false,
          error: "Device not found",
        });
      }

      const rows = telemetryRepository.findByDevice(
        deviceId,
        from,
        to,
        limit + 1,
      );

      const hasMore = rows.length > limit;

      const samples = rows.slice(0, limit);

      const nextFrom = hasMore
        ? samples[samples.length - 1].sampledAt + 1
        : null;

      return res.json({
        ok: true,
        deviceId,
        from,
        to,
        count: samples.length,
        hasMore,
        nextFrom,
        samples,
      });
    } catch (error) {
      console.error("History query failed:", error);

      return res.status(503).json({
        ok: false,
        error: "History unavailable",
      });
    }
  });

  // =====================================================
  // DAILY TELEMETRY HISTORY
  // =====================================================

  app.get("/api/history/daily", (req, res) => {
    const result = validateDailyHistoryQuery(req.query);

    if (!result.ok) {
      return res.status(400).json({
        ok: false,
        error: result.error,
      });
    }

    const { deviceId, from, to } = result.value;

    try {
      const device = deviceRepository.findById(deviceId);

      if (!device) {
        return res.status(404).json({
          ok: false,
          error: "Device not found",
        });
      }

      const days = getCombinedDailyStatistics(db, deviceId, from, to);

      return res.json({
        ok: true,
        deviceId,
        from,
        to,
        timezone: "UTC",
        count: days.length,
        days,
      });
    } catch (error) {
      console.error("Daily history query failed:", error);

      return res.status(503).json({
        ok: false,
        error: "Daily history unavailable",
      });
    }
  });

  // ===================================================
  // COMMAND HISTORY
  // ===================================================

  app.get("/api/commands", (req, res) => {
    const result = validateCommandHistoryQuery(req.query);

    if (!result.ok) {
      return res.status(400).json({
        ok: false,
        error: result.error,
      });
    }

    const { deviceId, limit } = result.value;

    try {
      const device = deviceRepository.findById(deviceId);

      if (!device) {
        return res.status(404).json({
          ok: false,
          error: "Device not found",
        });
      }

      // Refresh expiration state of an active command.

      commandManager.getStatus(deviceId);

      const commands = commandRepository.findByDevice(deviceId, limit);

      return res.json({
        ok: true,
        deviceId,
        count: commands.length,
        limit,
        commands,
      });
    } catch (error) {
      console.error("Command history failed:", error);

      return res.status(503).json({
        ok: false,
        error: "Command history unavailable",
      });
    }
  });

  // ===================================================
  // COMMAND DETAILS AND EVENTS
  // ===================================================

  app.get("/api/commands/:commandId", (req, res) => {
    const { commandId } = req.params;

    if (!validateCommandId(commandId)) {
      return res.status(400).json({
        ok: false,
        error: "Invalid command ID",
      });
    }

    try {
      let command = commandRepository.findById(commandId);

      if (!command) {
        return res.status(404).json({
          ok: false,
          error: "Command not found",
        });
      }

      // Update an expired command if it is still
      // managed by the current backend session.

      commandManager.getStatus(command.deviceId);

      command = commandRepository.findById(commandId);

      const events = commandRepository.findEvents(commandId);

      return res.json({
        ok: true,
        command,
        events,
      });
    } catch (error) {
      console.error("Command details failed:", error);

      return res.status(503).json({
        ok: false,
        error: "Command history unavailable",
      });
    }
  });

  app.use((error, req, res, next) => {
    if (error.code !== "COMMAND_STORAGE_UNAVAILABLE" || res.headersSent) {
      return next(error);
    }

    console.error("Command persistence failed:", error.cause);

    return res.status(503).json({
      ok: false,
      error: "Command storage unavailable",
    });
  });
  return app;
}

// =====================================================
// PRODUCTION / DEVELOPMENT STARTUP
// =====================================================

if (require.main === module) {
  const port = Number(process.env.PORT || 8787);
  const auth = createApiAuth(process.env);
  const host = resolveListenHost(process.env, auth);

  if (auth.mode === "disabled") {
    console.warn("API authentication disabled. Development/bench use only.");
  }

  const databasePath = resolve(
    process.env.DB_PATH || join(__dirname, "data", "thermostat.db"),
  );

  mkdirSync(dirname(databasePath), {
    recursive: true,
  });

  const db = openDatabase(databasePath);
  const app = createApp(db, { auth });

  const server = app.listen(port, host, () => {
    console.log(`Server running on ${host}:${port}`);
    console.log(`SQLite database: ${databasePath}`);
  });

  server.on("error", (error) => {
    console.error("Server error:", error);
    process.exitCode = 1;
    db.close();
  });

  // ===================================================
  // GRACEFUL SHUTDOWN
  // ===================================================

  let stopping = false;

  function shutdown() {
    if (stopping) return;

    stopping = true;

    console.log("Shutting down server...");

    server.close((error) => {
      db.close();

      if (error) {
        console.error(error);
        process.exitCode = 1;
      }

      console.log("Database connection closed.");
    });
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

module.exports = {
  createApp,
};
