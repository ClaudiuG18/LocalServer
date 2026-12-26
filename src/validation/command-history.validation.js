const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

function validateCommandHistoryQuery(query) {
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

  let limit = DEFAULT_LIMIT;

  if (query.limit !== undefined) {
    if (typeof query.limit !== "string" || !/^\d+$/.test(query.limit)) {
      return {
        ok: false,
        error: "Invalid command history limit",
      };
    }

    limit = Number(query.limit);
  }

  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return {
      ok: false,
      error: "Invalid command history limit",
    };
  }

  return {
    ok: true,

    value: {
      deviceId,
      limit,
    },
  };
}

function validateCommandId(commandId) {
  return (
    typeof commandId === "string" &&
    commandId.trim().length > 0 &&
    commandId.length <= 128
  );
}

module.exports = {
  validateCommandHistoryQuery,
  validateCommandId,
};
