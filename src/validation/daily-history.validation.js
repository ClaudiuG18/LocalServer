const { DAY_MS } = require("../services/retention.service");

const MAX_RANGE_DAYS = 3660;

function parseInteger(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    return null;
  }

  const number = Number(value);

  return Number.isSafeInteger(number) ? number : null;
}

// =====================================================
// DAILY HISTORY QUERY VALIDATION
// =====================================================

function validateDailyHistoryQuery(query) {
  const { deviceId } = query;

  if (
    typeof deviceId !== "string" ||
    deviceId.trim().length === 0 ||
    deviceId.length > 64
  ) {
    return {
      ok: false,
      error: "Invalid device ID",
    };
  }

  const from = parseInteger(query.from);
  const to = parseInteger(query.to);

  if (from === null || to === null || from >= to) {
    return {
      ok: false,
      error: "Invalid time range",
    };
  }

  if (from % DAY_MS !== 0 || to % DAY_MS !== 0) {
    return {
      ok: false,
      error: "Time range must use UTC day boundaries",
    };
  }

  if (to - from > MAX_RANGE_DAYS * DAY_MS) {
    return {
      ok: false,
      error: "Time range exceeds 3660 days",
    };
  }

  return {
    ok: true,
    value: {
      deviceId,
      from,
      to,
    },
  };
}

module.exports = {
  validateDailyHistoryQuery,
  MAX_RANGE_DAYS,
};
