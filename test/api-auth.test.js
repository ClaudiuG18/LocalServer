const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createApiAuth, resolveListenHost } = require("../src/security/api-auth");

// Deterministic test fixtures only; never use these values as real credentials.
const OPERATOR = "operator-test-".padEnd(64, "a");
const LIVING = "living-test-".padEnd(64, "b");
const CORIDOR = "coridor-test-".padEnd(64, "c");

function config(overrides = {}) {
  return {
    API_AUTH_MODE: "required",
    API_OPERATOR_TOKEN: OPERATOR,
    API_DEVICE_TOKENS: JSON.stringify({ Living: LIVING, Coridor: CORIDOR }),
    ...overrides,
  };
}

test("Development defaults to loopback with authentication disabled", () => {
  const auth = createApiAuth({});
  assert.equal(auth.mode, "disabled");
  assert.equal(resolveListenHost({}, auth), "127.0.0.1");
  assert.throws(() => resolveListenHost({ HOST: "0.0.0.0" }, auth), /explicit/);
  assert.equal(resolveListenHost({ HOST: "192.168.2.223", API_AUTH_MODE: "disabled" }, auth), "192.168.2.223");
});

test("Production fails closed without complete credentials", () => {
  assert.throws(() => createApiAuth({ NODE_ENV: "production" }), /API_OPERATOR_TOKEN/);
  assert.throws(() => createApiAuth({ NODE_ENV: "production", API_AUTH_MODE: "disabled" }), /cannot be disabled/);
  assert.equal(createApiAuth(config({ NODE_ENV: "production" })).mode, "required");
});

test("Partial or disabled token configuration is rejected", () => {
  assert.throws(() => createApiAuth({ API_OPERATOR_TOKEN: OPERATOR }), /API_DEVICE_TOKENS/);
  assert.throws(() => createApiAuth(config({ API_AUTH_MODE: "disabled" })), /cannot be disabled/);
  assert.throws(() => createApiAuth(config({ API_AUTH_MODE: "invalid" })), /Invalid API_AUTH_MODE/);
  assert.throws(() => createApiAuth(config({ API_OPERATOR_TOKEN: "short" })), /API_OPERATOR_TOKEN/);
});

test("Device token configuration rejects malformed maps and shared tokens", () => {
  for (const value of ["bad-json", "[]", "{}", "null"]) {
    assert.throws(() => createApiAuth(config({ API_DEVICE_TOKENS: value })), /API_DEVICE_TOKENS/);
  }
  for (const entries of [{ "": LIVING }, { Living: "short" }]) {
    assert.throws(() => createApiAuth(config({ API_DEVICE_TOKENS: JSON.stringify(entries) })), /device token/);
  }
  for (const entries of [{ Living: OPERATOR }, { Living: LIVING, Coridor: LIVING }]) {
    assert.throws(() => createApiAuth(config({ API_DEVICE_TOKENS: JSON.stringify(entries) })), /unique/);
  }
});
