const {
  normalizeNumber,
  MIN_SETPOINT,
  MAX_SETPOINT,
  MIN_CALIBRATION,
  MAX_CALIBRATION,
} = require("./thermostat.validation");

// The archived V1 firmware reports 0.3; current firmware uses 0.5.
const CURRENT_HYSTERESIS = 0.5;
const LEGACY_HYSTERESIS = 0.3;
const HYSTERESIS_TOLERANCE = 1e-6;

// =====================================================
// HELPER FUNCTIONS
// =====================================================

function optionalString(value, fallback = null) {
  return typeof value === "string" ? value : fallback;
}

function optionalBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

// =====================================================
// TELEMETRY VALIDATION
// =====================================================

function validateTelemetry(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return {
      ok: false,
      error: "Telemetry must be an object",
    };
  }

  // DEVICE ID

  if (
    typeof body.id !== "string" ||
    body.id.trim().length === 0 ||
    body.id.length > 64
  ) {
    return {
      ok: false,
      error: "Missing ESP id",
    };
  }

  const value = {
    id: body.id,
  };

  const sensorValid = optionalBoolean(body.sensorValid);

  // SENSOR MEASUREMENTS

  for (const field of ["temp", "rawTemp", "hum"]) {
    const number = normalizeNumber(body[field]);

    if (!Number.isFinite(number)) {
      // A device with a sensor fault must still be
      // able to report its diagnostic information.

      if (sensorValid === false) {
        value[field] = null;
        continue;
      }

      return {
        ok: false,
        error: `Invalid telemetry field: ${field}`,
      };
    }

    value[field] = number;
  }

  // THERMOSTAT SETTINGS

  for (const field of ["setpoint", "calibTemp", "hyst"]) {
    const number = normalizeNumber(body[field]);

    if (!Number.isFinite(number)) {
      return {
        ok: false,
        error: `Invalid telemetry field: ${field}`,
      };
    }

    value[field] = number;
  }

  if (value.setpoint < MIN_SETPOINT || value.setpoint > MAX_SETPOINT) {
    return {
      ok: false,
      error: "Invalid telemetry field: setpoint",
    };
  }

  if (value.calibTemp < MIN_CALIBRATION || value.calibTemp > MAX_CALIBRATION) {
    return {
      ok: false,
      error: "Invalid telemetry field: calibTemp",
    };
  }

  // HEATING COMMAND

  const relay = normalizeNumber(body.relay);

  if (relay !== 0 && relay !== 1) {
    return {
      ok: false,
      error: "Invalid relay value",
    };
  }

  value.relay = relay;

  // FIRMWARE INFORMATION

  value.firmwareVersion = optionalString(body.firmwareVersion);

  value.gitCommit = optionalString(body.gitCommit);

  value.gitDirty = optionalBoolean(body.gitDirty);

  // SENSOR DIAGNOSTICS

  value.sensorStatus = optionalString(body.sensorStatus, "unknown");

  value.sensorValid = sensorValid;

  // STORAGE DIAGNOSTICS

  value.settingsPersisted = optionalBoolean(body.settingsPersisted);

  value.storageStatus = optionalString(body.storageStatus, "unknown");
  // =====================================================
  // REMOTE CONTROL PROTOCOL
  // =====================================================

  const protocolVersion =
    body.protocolVersion === undefined ? 1 : body.protocolVersion;

  if (protocolVersion !== 1 && protocolVersion !== 2) {
    return {
      ok: false,
      error: "Unsupported protocol version",
    };
  }

  const supportedHysteresis =
    protocolVersion === 2
      ? [CURRENT_HYSTERESIS]
      : [LEGACY_HYSTERESIS, CURRENT_HYSTERESIS];

  if (!supportedHysteresis.some(
    (expected) => Math.abs(value.hyst - expected) <= HYSTERESIS_TOLERANCE,
  )) {
    return {
      ok: false,
      error: "Invalid telemetry field: hyst",
    };
  }

  value.protocolVersion = protocolVersion;

  value.bootId = null;
  value.settingsRevision = null;

  if (protocolVersion === 2) {
    if (
      typeof body.bootId !== "string" ||
      body.bootId.trim().length === 0 ||
      body.bootId.length > 64
    ) {
      return {
        ok: false,
        error: "Invalid boot ID",
      };
    }

    if (
      !Number.isSafeInteger(body.settingsRevision) ||
      body.settingsRevision < 0 ||
      body.settingsRevision > 0xffffffff
    ) {
      return {
        ok: false,
        error: "Invalid settings revision",
      };
    }

    value.bootId = body.bootId;
    value.settingsRevision = body.settingsRevision;
  }
  return {
    ok: true,
    value,
  };
}

module.exports = {
  validateTelemetry,
};
