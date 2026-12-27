const { createHash, timingSafeEqual } = require("node:crypto");

const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,256}$/;

function hashToken(token) {
  return createHash("sha256").update(token).digest();
}

function validToken(token) {
  return typeof token === "string" && TOKEN_PATTERN.test(token);
}

function getBearer(req) {
  const header = req.get("authorization");
  if (typeof header !== "string") return null;

  const match = /^Bearer ([A-Za-z0-9._~-]{32,256})$/i.exec(header);
  return match ? match[1] : null;
}

function matchesToken(token, expectedHash) {
  return token !== null && expectedHash !== undefined &&
    timingSafeEqual(hashToken(token), expectedHash);
}

function unauthorized(res) {
  res.set("WWW-Authenticate", "Bearer");
  return res.status(401).json({ ok: false, error: "Unauthorized" });
}

// Configuration must be validated before opening the database or listening.
function createApiAuth(env = process.env) {
  const production = env.NODE_ENV === "production";
  const configured = env.API_OPERATOR_TOKEN !== undefined ||
    env.API_DEVICE_TOKENS !== undefined;
  const mode = env.API_AUTH_MODE ?? (production || configured ? "required" : "disabled");

  if (mode !== "required" && mode !== "disabled") {
    throw new Error("Invalid API_AUTH_MODE");
  }

  if (mode === "disabled") {
    if (production || configured) {
      throw new Error("API authentication cannot be disabled in production or with configured tokens");
    }

    return {
      mode,
      requireDevice(req, res, next) { next(); },
      requireOperator(req, res, next) { next(); },
    };
  }

  if (!validToken(env.API_OPERATOR_TOKEN)) {
    throw new Error("Invalid or missing API_OPERATOR_TOKEN");
  }

  let entries;
  try {
    entries = JSON.parse(env.API_DEVICE_TOKENS);
  } catch {
    throw new Error("Invalid or missing API_DEVICE_TOKENS");
  }

  if (!entries || typeof entries !== "object" || Array.isArray(entries) ||
      Object.keys(entries).length === 0) {
    throw new Error("API_DEVICE_TOKENS must be a non-empty object");
  }

  const operatorHash = hashToken(env.API_OPERATOR_TOKEN);
  const knownTokens = new Set([env.API_OPERATOR_TOKEN]);
  const deviceHashes = new Map();

  for (const [id, token] of Object.entries(entries)) {
    if (id.trim().length === 0 || id.length > 64 || !validToken(token)) {
      throw new Error("Invalid device token configuration");
    }
    if (knownTokens.has(token)) {
      throw new Error("API tokens must be unique");
    }
    knownTokens.add(token);
    deviceHashes.set(id, hashToken(token));
  }

  return {
    mode,
    requireDevice(req, res, next) {
      const id = req.body?.id;
      const expected = typeof id === "string" ? deviceHashes.get(id) : undefined;

      if (!matchesToken(getBearer(req), expected)) {
        return unauthorized(res);
      }
      next();
    },
    requireOperator(req, res, next) {
      if (!matchesToken(getBearer(req), operatorHash)) {
        return unauthorized(res);
      }
      next();
    },
  };
}

function resolveListenHost(env, auth) {
  const host = env.HOST || "127.0.0.1";
  if (
    auth.mode === "disabled" &&
    host !== "127.0.0.1" &&
    host !== "::1" &&
    env.API_AUTH_MODE !== "disabled"
  ) {
    throw new Error("Non-loopback development binding requires explicit API_AUTH_MODE=disabled");
  }
  return host;
}

module.exports = {
  createApiAuth,
  resolveListenHost,
};
