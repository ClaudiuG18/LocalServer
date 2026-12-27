const {
  DEVICE_OFFLINE_TIMEOUT_MS,
} = require("./device.service");

const { COMMAND_TTL_MS } = require("./command.service");

class LegacyCommandManager {
  constructor({ clock = Date.now } = {}) {
    this.clock = clock;
    this.commands = new Map();
  }

  clear(deviceId) {
    this.commands.delete(deviceId);
  }

  getActive(deviceId) {
    const command = this.commands.get(deviceId);

    if (!command) return null;

    if (this.clock() >= command.expiresAt) {
      this.clear(deviceId);
      return null;
    }

    return command;
  }

  getValues(deviceId) {
    const command = this.getActive(deviceId);
    return command ? { ...command.values } : {};
  }

  queue(device, values) {
    const existing = this.getActive(device.id);

    this.commands.set(device.id, {
      values: {
        ...(existing?.values || {}),
        ...values,
      },
      expectedSetpoint: device.setpoint,
      expectedCalibration: device.calibTemp,
      expiresAt: existing?.expiresAt ?? this.clock() + COMMAND_TTL_MS,
    });
  }

  take(telemetry, previous) {
    const command = this.getActive(telemetry.id);

    if (!command) return {};

    // Legacy delivery is one-shot, including cancellation.
    this.clear(telemetry.id);

    if (
      !previous ||
      !Number.isFinite(previous.lastUpdate) ||
      this.clock() - previous.lastUpdate >= DEVICE_OFFLINE_TIMEOUT_MS
    ) {
      return {};
    }

    // V1 has no revision or boot ID. Compare reported settings instead.
    if (
      telemetry.setpoint !== command.expectedSetpoint ||
      telemetry.calibTemp !== command.expectedCalibration
    ) {
      return {};
    }

    return { ...command.values };
  }
}

module.exports = {
  LegacyCommandManager,
};
