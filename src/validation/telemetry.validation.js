const { normalizeNumber } = require("./thermostat.validation");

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
