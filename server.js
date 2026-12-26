const express = require("express");
const cors = require("cors");
const app = express();

const {
  validateControlCommand,
} = require("./src/validation/thermostat.validation");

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

app.post("/api/esp", (req, res) => {
  console.log("Primesc de la ESP:", req.body);

  const { id, temp, rawTemp, hum, setpoint, calibTemp, hyst, relay } = req.body;

  // ---------------------------------------------------
  // Verificare ID
  // ---------------------------------------------------

  if (!id) {
    return res.status(400).json({
      ok: false,
      error: "Missing ESP id",
    });
  }

  // ---------------------------------------------------
  // Verificăm dacă există o comandă de la website
  // ---------------------------------------------------

  const espCmd = cmdStore[id] || {};

  const commandSetpoint =
    espCmd.setpoint !== undefined ? Number(espCmd.setpoint) : Number(setpoint);

  const commandCalibTemp =
    espCmd.calibTemp !== undefined
      ? Number(espCmd.calibTemp)
      : Number(calibTemp);

  // ---------------------------------------------------
  // Salvăm datele REALE raportate de ESP
  // ---------------------------------------------------

  dataStore[id] = {
    id,

    temp: Number(temp),
    rawTemp: Number(rawTemp),
    hum: Number(hum),

    setpoint: Number(setpoint),
    calibTemp: Number(calibTemp),
    hyst: Number(hyst),

    relay: Number(relay),

    lastUpdate: Date.now(),
  };

  // ---------------------------------------------------
  // LOG
  // ---------------------------------------------------

  console.log(
    `ESP ${id} | ` +
      `temp: ${temp} | ` +
      `rawTemp: ${rawTemp} | ` +
      `hum: ${hum} | ` +
      `setpoint: ${setpoint} | ` +
      `calib: ${calibTemp} | ` +
      `hyst: ${hyst} | ` +
      `relay: ${relay}`,
  );

  // ---------------------------------------------------
  // COMANDA A FOST LIVRATĂ
  // ---------------------------------------------------
  //
  // Foarte important:
  //
  // Dacă website-ul a trimis o comandă,
  // o trimitem către ESP o singură dată.
  //
  // După ce ESP a primit răspunsul,
  // ștergem comanda.
  //
  // Astfel o valoare veche de pe server
  // nu poate suprascrie o valoare setată
  // ulterior din aplicația MAUI.
  // ---------------------------------------------------

  const hadCommand = Object.keys(espCmd).length > 0;

  if (hadCommand) {
    delete cmdStore[id];

    console.log(`Command delivered to ESP ${id} and removed from cmdStore.`);
  }

  // ---------------------------------------------------
  // RESPONSE → ESP
  // ---------------------------------------------------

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

  const rooms = Object.values(dataStore);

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
