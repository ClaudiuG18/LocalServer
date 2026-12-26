const express = require("express");
const cors = require("cors");
const app = express();
const {
  validateControlCommand,
} = require("./src/validation/thermostat.validation");
const { validateTelemetry } = require("./src/validation/telemetry.validation");
const { withDeviceStatus } = require("./src/services/device.service");
app.use(cors());
app.use(express.json());

// =====================================================
// DATA
// =====================================================

// Ultimele date raportate de fiecare ESP
let dataStore = Object.create(null);

// Comenzi trimise de website către ESP
// Comanda este ștearsă după ce este livrată ESP-ului.
let cmdStore = Object.create(null);

// =====================================================
// TEST
// =====================================================

app.get("/api", (req, res) => {
  res.json({
    app: "merge",
  });
});

// =====================================================
// ESP → SERVER
// =====================================================

// =====================================================
// ESP → SERVER
// =====================================================

app.post("/api/esp", (req, res) => {
  const result = validateTelemetry(req.body);

  if (!result.ok) {
    return res.status(400).json({
      ok: false,
      error: result.error,
    });
  }

  const telemetry = result.value;

  const { id, setpoint, calibTemp } = telemetry;

  // ===================================================
  // STORE REPORTED DEVICE STATE
  // ===================================================

  const previous = dataStore[id];

  dataStore[id] = {
    ...telemetry,
    lastUpdate: Date.now(),
  };

  // Log initialization and sensor status changes only.

  if (!previous) {
    console.log(`Device registered: ${id}`);
  } else if (previous.sensorStatus !== telemetry.sensorStatus) {
    console.log(`${id}: Sensor status changed to ${telemetry.sensorStatus}`);
  }

  // ===================================================
  // LEGACY COMMAND HANDLING
  // ===================================================

  const espCmd = cmdStore[id] || {};

  const commandSetpoint = espCmd.setpoint ?? setpoint;

  const commandCalibTemp = espCmd.calibTemp ?? calibTemp;

  const hadCommand = Object.keys(espCmd).length > 0;

  if (hadCommand) {
    delete cmdStore[id];

    console.log(`Legacy command included in response for ${id}`);
  }

  // ===================================================
  // RESPONSE
  // ===================================================

  res.json({
    ok: true,

    cmd: {
      setpoint: commandSetpoint,
      calibTemp: commandCalibTemp,
    },
  });
});

// =====================================================
// WEBSITE → SERVER
// =====================================================

// =====================================================
// WEBSITE → SERVER
// =====================================================

app.post("/api/server", (req, res) => {
  const { id, cmd: incomingCmd } = req.body || {};

  // Detect read-only polling requests.

  const isEmptyCommand =
    incomingCmd !== null &&
    typeof incomingCmd === "object" &&
    !Array.isArray(incomingCmd) &&
    Object.keys(incomingCmd).length === 0;

  const hasCommand =
    incomingCmd !== undefined && incomingCmd !== null && !isEmptyCommand;

  // ===================================================
  // VALIDATE COMMAND
  // ===================================================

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

    // Store only validated parameters.

    cmdStore[id] = {
      ...(cmdStore[id] || {}),
      ...result.value,
    };

    console.log(`Command for ${id}:`, cmdStore[id]);
  }

  // ===================================================
  // RESPONSE
  // ===================================================

  const now = Date.now();

  const rooms = Object.values(dataStore).map((device) =>
    withDeviceStatus(device, now),
  );

  res.json({
    rooms,

    cmd: id ? cmdStore[id] || {} : {},
  });
});

// =====================================================
// START SERVER
// =====================================================

// =====================================================
// START SERVER
// =====================================================

if (require.main === module) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "0.0.0.0";

  app.listen(port, host, () => {
    console.log(`Server running on ${host}:${port}`);
  });
}

module.exports = app;
