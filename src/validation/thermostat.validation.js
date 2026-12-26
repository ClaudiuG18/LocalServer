// =====================================================
// PARAMETER LIMITS
// =====================================================

const MIN_SETPOINT = 5;
const MAX_SETPOINT = 30;

const MIN_CALIBRATION = -20;
const MAX_CALIBRATION = 20;

// =====================================================
// NUMBER NORMALIZATION
// =====================================================

function normalizeNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : NaN;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();

    // Accept decimal numbers only.
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) {
      return NaN;
    }

    return Number(trimmed);
  }

  return NaN;
}

// =====================================================
// CONTROL COMMAND VALIDATION
// =====================================================

function validateControlCommand(command) {
  if (
    command === null ||
    typeof command !== "object" ||
    Array.isArray(command)
  ) {
    return {
      ok: false,
      error: "Command must be an object",
    };
  }

  const value = {};

  // SETPOINT

  if (Object.hasOwn(command, "setpoint")) {
    const setpoint = normalizeNumber(command.setpoint);

    if (
      !Number.isFinite(setpoint) ||
      setpoint < MIN_SETPOINT ||
      setpoint > MAX_SETPOINT
    ) {
      return {
        ok: false,
        error: "Setpoint must be between 5 and 30",
      };
    }

    value.setpoint = setpoint;
  }

  // CALIBRATION

  if (Object.hasOwn(command, "calibTemp")) {
    const calibration = normalizeNumber(command.calibTemp);

    if (
      !Number.isFinite(calibration) ||
      calibration < MIN_CALIBRATION ||
      calibration > MAX_CALIBRATION
    ) {
      return {
        ok: false,
        error: "Calibration must be between -20 and 20",
      };
    }

    value.calibTemp = calibration;
  }

  // EMPTY COMMAND

  if (Object.keys(value).length === 0) {
    return {
      ok: false,
      error: "No supported control parameters",
    };
  }

  return {
    ok: true,
    value,
  };
}

// =====================================================
// EXPORTS
// =====================================================

module.exports = {
  normalizeNumber,
  validateControlCommand,
  MIN_SETPOINT,
  MAX_SETPOINT,
  MIN_CALIBRATION,
  MAX_CALIBRATION,
};
