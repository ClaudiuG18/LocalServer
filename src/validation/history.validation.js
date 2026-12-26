const MAX_RANGE_MS = 31 * 24 * 60 * 60 * 1000;

const DEFAULT_LIMIT = 1440;
const MAX_LIMIT = 5000;

// =====================================================
// PARSE INTEGER
// =====================================================

function parseInteger(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    return null;
  }

  const number = Number(value);

  return Number.isSafeInteger(number) ? number : null;
}

// =====================================================
// HISTORY QUERY VALIDATION
// =====================================================

function validateHistoryQuery(query) {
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

  if (to - from > MAX_RANGE_MS) {
    return {
      ok: false,
      error: "Time range exceeds 31 days",
    };
  }

  const limit =
    query.limit === undefined ? DEFAULT_LIMIT : parseInteger(query.limit);

  if (limit === null || limit < 1 || limit > MAX_LIMIT) {
    return {
      ok: false,
      error: "Invalid history limit",
    };
  }

  return {
    ok: true,

    value: {
      deviceId,
      from,
      to,
      limit,
    },
  };
}

module.exports = {
  validateHistoryQuery,
};
