const { randomUUID } = require("node:crypto");

const {
  validateControlCommand,
} = require("../validation/thermostat.validation");

const { DEVICE_OFFLINE_TIMEOUT_MS } = require("./device.service");

const COMMAND_TTL_MS = 60_000;

class CommandManager {
  constructor({ clock = Date.now, idFactory = randomUUID } = {}) {
    this.commands = new Map();

    this.clock = clock;
    this.idFactory = idFactory;
  }

  // ===================================================
  // HELPERS
  // ===================================================

  isActive(command) {
    return command.status === "pending" || command.status === "sent";
  }

  getInternal(deviceId) {
    const command = this.commands.get(deviceId);

    if (!command) return null;

    if (this.isActive(command) && this.clock() >= command.expiresAt) {
      command.status = "expired";
      command.completedAt = this.clock();
    }

    return command;
  }

  getStatus(deviceId) {
    const command = this.getInternal(deviceId);

    if (!command) return null;

    return {
      ...command,
      values: { ...command.values },
    };
  }

  // ===================================================
  // QUEUE COMMAND
  // ===================================================

  queue(device, input) {
    if (
      !device ||
      typeof device.id !== "string" ||
      device.protocolVersion !== 2 ||
      typeof device.bootId !== "string" ||
      device.bootId.length === 0 ||
      !Number.isSafeInteger(device.settingsRevision) ||
      device.settingsRevision < 0
    ) {
      return {
        ok: false,
        error: "Unsupported device protocol",
      };
    }

    const now = this.clock();

    if (
      !Number.isFinite(device.lastUpdate) ||
      now - device.lastUpdate >= DEVICE_OFFLINE_TIMEOUT_MS
    ) {
      return {
        ok: false,
        error: "Device is offline",
      };
    }

    const validation = validateControlCommand(input);

    if (!validation.ok) {
      return validation;
    }

    const existing = this.getInternal(device.id);

    if (existing && this.isActive(existing)) {
      return {
        ok: false,
        error: "A command is already pending",
      };
    }

    const command = {
      commandId: this.idFactory(),
      deviceId: device.id,

      values: validation.value,

      expectedBootId: device.bootId,
      expectedRevision: device.settingsRevision,

      status: "pending",

      createdAt: now,
      expiresAt: now + COMMAND_TTL_MS,

      sentAt: null,
      completedAt: null,

      attempts: 0,
      settingsPersisted: null,
      reason: null,
    };

    this.commands.set(device.id, command);

    return {
      ok: true,
      command: this.getStatus(device.id),
    };
  }

  // ===================================================
  // GET COMMAND FOR ESP
  // ===================================================

  nextForDevice(device) {
    if (device.protocolVersion !== 2) {
      return null;
    }

    const command = this.getInternal(device.id);

    if (!command || !this.isActive(command)) {
      return null;
    }

    // Reject delivery if the device has restarted or
    // its settings have changed since command creation.

    if (
      device.bootId !== command.expectedBootId ||
      device.settingsRevision !== command.expectedRevision
    ) {
      command.status = command.attempts === 0 ? "cancelled" : "unconfirmed";

      command.reason =
        device.bootId !== command.expectedBootId
          ? "boot_changed"
          : "revision_changed";

      command.completedAt = this.clock();

      return null;
    }

    const now = this.clock();

    command.status = "sent";
    command.sentAt ??= now;
    command.attempts++;

    return {
      commandId: command.commandId,

      expectedBootId: command.expectedBootId,
      expectedRevision: command.expectedRevision,

      expiresInMs: Math.max(0, command.expiresAt - now),

      values: { ...command.values },
    };
  }

  // ===================================================
  // ACKNOWLEDGE COMMAND
  // ===================================================

  acknowledge(device, ack) {
    if (device.protocolVersion !== 2 || !ack || typeof ack !== "object") {
      return false;
    }

    const command = this.getInternal(device.id);

    if (
      !command ||
      command.status !== "sent" ||
      ack.commandId !== command.commandId ||
      device.bootId !== command.expectedBootId
    ) {
      return false;
    }

    if (ack.status !== "applied" && ack.status !== "rejected") {
      return false;
    }

    if (
      ack.status === "applied" &&
      typeof ack.settingsPersisted !== "boolean"
    ) {
      return false;
    }

    command.status = ack.status;

    command.settingsPersisted =
      ack.status === "applied" ? ack.settingsPersisted : null;

    command.reason = typeof ack.reason === "string" ? ack.reason : null;

    command.completedAt = this.clock();

    return true;
  }
}

module.exports = {
  CommandManager,
  COMMAND_TTL_MS,
};
